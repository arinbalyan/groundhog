import http = require("node:http");
import https = require("node:https");
import net = require("node:net");
import stream = require("node:stream");

/**
 * Bridge Node's real HTTP implementation onto the simulated network.
 *
 * The HTTP parser, IncomingMessage/ServerResponse and ClientRequest are Node's
 * own; only the socket they read and write is simulated. This keeps framework
 * compatibility without a second HTTP implementation.
 */

export interface SimLike {
  connecting: boolean;
  remoteAddress: string;
  remotePort: number;
  on(event: string, listener: (...args: never[]) => void): this;
  write(data: string | Buffer, callback?: () => void): boolean;
  end(data?: string | Buffer): this;
  destroy(error?: Error): this;
  pause(): this;
  resume(): this;
  address(): { address: string; family: string; port: number };
}

/** A Duplex view of a SimSocket, which is what http.Server/ClientRequest expect. */
export class HttpSocket extends stream.Duplex {
  private readonly sim: SimLike;

  constructor(sim: SimLike) {
    super();
    this.sim = sim;
    sim.on("data", ((chunk: Buffer) => {
      if (!this.push(chunk)) sim.pause();
    }) as never);
    sim.on("end", (() => {
      this.push(null);
    }) as never);
    sim.on("close", (() => {
      if (!this.destroyed) this.destroy();
    }) as never);
    sim.on("error", ((error: Error) => {
      this.destroy(error);
    }) as never);
    sim.on("connect", (() => {
      this.emit("connect");
    }) as never);
  }

  _read(): void {
    this.sim.resume();
  }

  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    try {
      this.sim.write(chunk);
      callback();
    } catch (error) {
      callback(error as Error);
    }
  }

  _final(callback: (error?: Error | null) => void): void {
    try {
      this.sim.end();
      callback();
    } catch (error) {
      callback(error as Error);
    }
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.sim.destroy();
    callback(error);
  }

  setTimeout(): this {
    return this;
  }

  setNoDelay(): this {
    return this;
  }

  setKeepAlive(): this {
    return this;
  }

  ref(): this {
    return this;
  }

  unref(): this {
    return this;
  }

  destroySoon(): void {
    this.end();
  }

  address(): { address: string; family: string; port: number } {
    return this.sim.address();
  }

  get remoteAddress(): string {
    return this.sim.remoteAddress;
  }

  get connecting(): boolean {
    return this.sim.connecting;
  }

  get remotePort(): number {
    return this.sim.remotePort;
  }
}

function urlOptions(url: URL): http.RequestOptions {
  return {
    protocol: url.protocol,
    hostname: url.hostname,
    port: url.port,
    path: `${url.pathname}${url.search}`,
    auth: url.username ? `${url.username}:${url.password}` : undefined,
  };
}

/** Give the request a createConnection that dials the simulated network. */
function withSimulatedConnection(args: unknown[]): unknown[] {
  const next = [...args];
  let options: http.RequestOptions | undefined;
  const first = next[0];
  if (first && typeof first === "object" && !(first instanceof URL)) {
    options = first as http.RequestOptions;
  } else if (typeof first === "string" || first instanceof URL) {
    const url = new URL(String(first));
    const second = next[1];
    options = { ...urlOptions(url), ...(second && typeof second === "object" ? second : {}) } as http.RequestOptions;
    next.splice(0, second && typeof second === "object" ? 2 : 1, options);
  }
  if (options && !options.createConnection) {
    options.createConnection = ((opts: { port?: number; host?: string }) => {
      const socket = net.connect(opts.port ?? 80, opts.host ?? "localhost") as unknown as SimLike;
      return new HttpSocket(socket) as unknown as net.Socket;
    }) as never;
  }
  return next;
}

export function installHttp(): void {
  const httpModule = http as unknown as Record<string, unknown>;
  const httpsModule = https as unknown as Record<string, unknown>;
  const realCreateServer = http.createServer.bind(http);

  httpModule.createServer = ((options?: unknown, listener?: unknown) => {
    const opts = typeof options === "function" ? undefined : (options as http.ServerOptions);
    const handler = (typeof options === "function" ? options : listener) as http.RequestListener | undefined;
    const server = opts ? realCreateServer(opts, handler) : handler ? realCreateServer(handler) : realCreateServer();
    // Node caches the Date header from the real clock; suppress it so response
    // bytes stay deterministic. Apps can still set Date explicitly.
    server.prependListener("request", (_request, response) => {
      response.sendDate = false;
    });
    let simServer: net.Server | undefined;
    Object.defineProperty(server, "listening", {
      configurable: true,
      get: () => Boolean(simServer?.listening),
    });
    server.listen = ((...args: unknown[]) => {
      let port = 0;
      let callback: (() => void) | undefined;
      for (const arg of args) {
        if (typeof arg === "number") port = arg;
        else if (typeof arg === "string" && /^\d+$/.test(arg)) port = Number(arg);
        else if (arg && typeof arg === "object" && "port" in arg) port = Number((arg as { port?: number }).port ?? 0);
        else if (typeof arg === "function") callback = arg as () => void;
      }
      simServer = net.createServer((socket) => {
        server.emit("connection", new HttpSocket(socket as unknown as SimLike));
      });
      simServer.listen(port, () => {
        server.emit("listening");
        callback?.();
      });
      return server;
    }) as unknown as typeof server.listen;
    server.close = ((callback?: (error?: Error) => void) => {
      const done = (): void => {
        server.emit("close");
        callback?.();
      };
      if (simServer) simServer.close(done);
      else queueMicrotask(done);
      return server;
    }) as unknown as typeof server.close;
    server.address = (() => {
      // Real servers return null before listen(); supertest relies on that to
      // decide whether it must start the server itself.
      return simServer ? simServer.address() : null;
    }) as typeof server.address;
    return server;
  }) as unknown as typeof http.createServer;

  const realRequest = http.request.bind(http);
  const request = function (this: unknown, ...args: unknown[]): http.ClientRequest {
    return realRequest(...(withSimulatedConnection(args) as [never]));
  } as unknown as typeof http.request;
  httpModule.request = request;
  httpModule.get = ((...args: unknown[]) => {
    const req = request(...(args as [never]));
    req.end();
    return req;
  }) as typeof http.get;

  // http.Agent bypasses options.createConnection: it calls
  // Agent.prototype.createConnection, which normally dials the real network.
  // Point both the plain and TLS agents at the simulated socket.
  const makeConnection = (options: { port?: number | string; host?: string; hostname?: string }): net.Socket => {
    const port = Number(options.port ?? 80);
    const host = options.host ?? options.hostname ?? "localhost";
    return new HttpSocket(net.connect(port, host) as unknown as SimLike) as unknown as net.Socket;
  };
  for (const Agent of [http.Agent, https.Agent]) {
    if (Agent && Agent.prototype && "createConnection" in Agent.prototype) {
      (Agent.prototype as unknown as { createConnection: unknown }).createConnection = function (options: unknown) {
        return makeConnection(options as never);
      };
    }
  }

  // TLS is not modeled: inside the virtual world https uses the same
  // plaintext path. The data never leaves the simulated process.
  httpsModule.createServer = httpModule.createServer;
  httpsModule.request = httpModule.request;
  httpsModule.get = httpModule.get;
}
