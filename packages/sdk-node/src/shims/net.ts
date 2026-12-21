import { EventEmitter } from "node:events";
import net = require("node:net");
import type { SimEvent } from "@arinbalyan/groundhog-protocol";
import { resultOf, send } from "../channel";
import { onEvent, release, retain } from "../state";

type Inbound = Extract<SimEvent, { type: "net.data" | "net.end" }>;

let nextHandle = 1;
interface SocketEnds {
  client?: SimSocket;
  server?: SimSocket;
}
// Both ends of a connection can live in one process (loopback, e.g. supertest),
// so sockets are keyed by connection *and* side.
const sockets = new Map<number, SocketEnds>();

function registerSocket(connId: number, side: "client" | "server", socket: SimSocket): void {
  const ends = sockets.get(connId) ?? {};
  ends[side] = socket;
  sockets.set(connId, ends);
}

function socketFor(connId: number, side: "client" | "server"): SimSocket | undefined {
  const ends = sockets.get(connId);
  return ends ? ends[side] : undefined;
}
const servers = new Map<number, SimServer>();
const orphanEvents = new Map<string, SimEvent[]>();

function asError(error: unknown): NodeJS.ErrnoException {
  const source = error as { code?: string; message?: string };
  return Object.assign(new Error(source?.message ?? String(error)), { code: source?.code ?? "EIO" });
}

class SimSocket extends EventEmitter {
  readonly handle = nextHandle++;
  connId = 0;
  side: "client" | "server" = "client";
  connecting = false;
  destroyed = false;
  writable = true;
  readable = true;
  encoding: BufferEncoding | null = null;
  remoteAddress = "";
  remotePort = 0;
  bytesRead = 0;
  bytesWritten = 0;
  private expectedSeq = 0;
  private readonly inbound = new Map<number, Inbound>();
  private readonly pendingWrites: Array<{ data: Buffer; callback?: () => void }> = [];
  private readonly dataQueue: Buffer[] = [];
  private paused = false;
  private retained = false;

  constructor() {
    super();
    this.retain();
  }

  private retain(): void {
    if (this.retained) return;
    this.retained = true;
    retain();
  }

  private unretain(): void {
    if (!this.retained) return;
    this.retained = false;
    release();
  }

  setEncoding(encoding: BufferEncoding): this {
    this.encoding = encoding;
    return this;
  }

  setNoDelay(): this {
    return this;
  }

  setKeepAlive(): this {
    return this;
  }

  setTimeout(): this {
    return this;
  }

  pause(): this {
    this.paused = true;
    return this;
  }

  resume(): this {
    this.paused = false;
    while (!this.paused && this.dataQueue.length > 0) {
      const chunk = this.dataQueue.shift() as Buffer;
      this.emit("data", this.encoding ? chunk.toString(this.encoding) : chunk);
    }
    return this;
  }

  address(): { address: string; family: string; port: number } {
    return { address: "10.0.0.1", family: "IPv4", port: 0 };
  }

  attach(connId: number, side: "client" | "server"): void {
    this.connId = connId;
    this.side = side;
    registerSocket(connId, side, this);
  }

  connected(): void {
    this.connecting = false;
    this.flushWrites();
    this.emit("connect");
    this.emit("ready");
  }

  private flushWrites(): void {
    while (this.pendingWrites.length > 0 && this.connId !== 0 && !this.destroyed) {
      const pending = this.pendingWrites.shift() as { data: Buffer; callback?: () => void };
      this.writeNow(pending.data, pending.callback);
    }
  }

  private writeNow(data: Buffer, callback?: () => void): boolean {
    try {
      const result = resultOf<{ bytes: number }>(send({ op: "net.write", connId: this.connId, side: this.side, data: data.toString("base64") }));
      this.bytesWritten += result.bytes;
      if (callback) queueMicrotask(callback);
      return true;
    } catch (error) {
      queueMicrotask(() => this.emit("error", asError(error)));
      return false;
    }
  }

  write(data: string | Buffer, encodingOrCallback?: BufferEncoding | (() => void), callback?: () => void): boolean {
    if (this.destroyed || !this.writable) {
      queueMicrotask(() => this.emit("error", Object.assign(new Error("write after end"), { code: "EPIPE" })));
      return false;
    }
    const encoding = typeof encodingOrCallback === "string" ? encodingOrCallback : undefined;
    const cb = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
    const buffer = typeof data === "string" ? Buffer.from(data, encoding ?? "utf8") : data;
    if (this.connId === 0 || this.connecting) {
      this.pendingWrites.push({ data: buffer, callback: cb });
      return true;
    }
    return this.writeNow(buffer, cb);
  }

  end(data?: string | Buffer, encodingOrCallback?: BufferEncoding | (() => void), callback?: () => void): this {
    if (data !== undefined) this.write(data, encodingOrCallback as BufferEncoding, callback);
    if (this.connId !== 0 && !this.destroyed) {
      try {
        resultOf(send({ op: "net.end", connId: this.connId, side: this.side }));
      } catch (error) {
        queueMicrotask(() => this.emit("error", asError(error)));
      }
    }
    this.writable = false;
    queueMicrotask(() => this.emit("finish"));
    return this;
  }

  destroy(error?: Error): this {
    if (this.destroyed) return this;
    if (this.connId !== 0) {
      try {
        resultOf(send({ op: "net.destroy", connId: this.connId, side: this.side }));
      } catch {
        // already gone
      }
    }
    this.close(error);
    return this;
  }

  private close(error?: Error): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.readable = false;
    this.writable = false;
    this.unretain();
    if (error) this.emit("error", error);
    this.emit("close");
  }

  receive(event: Inbound): void {
    if (this.destroyed) return;
    if (event.streamSeq < this.expectedSeq) return;
    this.inbound.set(event.streamSeq, event);
    while (this.inbound.has(this.expectedSeq)) {
      const next = this.inbound.get(this.expectedSeq) as Inbound;
      this.inbound.delete(this.expectedSeq);
      this.expectedSeq++;
      if (next.type === "net.data") {
        const chunk = Buffer.from(next.data, "base64");
        this.bytesRead += chunk.length;
        this.push(chunk);
      } else {
        this.push(null);
      }
    }
  }

  private push(chunk: Buffer | null): void {
    if (chunk === null) {
      this.readable = false;
      this.emit("end");
      this.close();
      return;
    }
    if (this.paused) {
      this.dataQueue.push(chunk);
      return;
    }
    this.emit("data", this.encoding ? chunk.toString(this.encoding) : chunk);
  }

  fail(error: NodeJS.ErrnoException): void {
    this.close(error);
  }
}

class SimServer extends EventEmitter {
  readonly handle = nextHandle++;
  listening = false;
  port = 0;
  private retained = false;

  constructor(listener?: (socket: SimSocket) => void) {
    super();
    if (listener) this.on("connection", listener);
  }

  listen(...args: unknown[]): this {
    let port = 0;
    let callback: (() => void) | undefined;
    for (const arg of args) {
      if (typeof arg === "number") port = arg;
      else if (typeof arg === "function") callback = arg as () => void;
    }
    try {
      const result = resultOf<{ port: number }>(send({ op: "net.listen", handle: this.handle, port }));
      this.port = result.port;
      this.listening = true;
      if (!this.retained) {
        this.retained = true;
        retain();
      }
      servers.set(this.handle, this);
      queueMicrotask(() => {
        this.emit("listening");
        callback?.();
      });
    } catch (error) {
      queueMicrotask(() => this.emit("error", asError(error)));
    }
    return this;
  }

  address(): { address: string; family: string; port: number } | null {
    if (!this.listening) return null;
    return { address: "0.0.0.0", family: "IPv4", port: this.port };
  }

  close(callback?: () => void): this {
    if (this.listening) {
      try {
        resultOf(send({ op: "net.closeServer", handle: this.handle }));
      } catch {
        // host already closing
      }
      this.listening = false;
      servers.delete(this.handle);
      if (this.retained) {
        this.retained = false;
        release();
      }
    }
    queueMicrotask(() => {
      callback?.();
      this.emit("close");
    });
    return this;
  }
}

function parseConnectArgs(args: unknown[]): { port: number; host: string; callback?: () => void } {
  let port = 0;
  let host = "127.0.0.1";
  let callback: (() => void) | undefined;
  for (const arg of args) {
    if (typeof arg === "number") port = arg;
    else if (typeof arg === "string") host = arg;
    else if (typeof arg === "function") callback = arg as () => void;
    else if (arg && typeof arg === "object") {
      const options = arg as { port?: number | string; host?: string };
      if (typeof options.port === "number") port = options.port;
      else if (typeof options.port === "string" && options.port !== "") port = Number(options.port);
      if (typeof options.host === "string") host = options.host;
    }
  }
  return { port, host, callback };
}

function connect(...args: unknown[]): SimSocket {
  const { port, host, callback } = parseConnectArgs(args);
  const socket = new SimSocket();
  socket.connecting = true;
  if (callback) socket.once("connect", callback);
  try {
    const result = resultOf<{ connId: number }>(send({ op: "net.connect", handle: socket.handle, host, port }));
    socket.attach(result.connId, "client");
  } catch (error) {
    queueMicrotask(() => socket.fail(asError(error)));
  }
  return socket;
}

function accept(event: Extract<SimEvent, { type: "net.accept" }>): void {
  const socket = new SimSocket();
  socket.attach(event.connId, "server");
  socket.remoteAddress = event.remoteNode;
  socket.remotePort = event.remotePort;
  const pending = orphanEvents.get(`${event.connId}:server`) ?? [];
  orphanEvents.delete(`${event.connId}:server`);
  const server = servers.get(event.serverHandle);
  if (server) server.emit("connection", socket);
  for (const orphan of pending) route(orphan);
}

function route(event: SimEvent): void {
  if (event.type === "net.data" || event.type === "net.end") {
    const socket = socketFor(event.connId, event.side);
    if (socket) socket.receive(event);
    else {
      const key = `${event.connId}:${event.side}`;
      const list = orphanEvents.get(key) ?? [];
      list.push(event);
      orphanEvents.set(key, list);
    }
  } else if (event.type === "net.error") {
    const socket = socketFor(event.connId, event.side);
    const error = Object.assign(new Error(event.message), { code: event.code });
    if (socket) socket.fail(error);
  } else if (event.type === "net.connected") {
    socketFor(event.connId, "client")?.connected();
  }
}

const RealSocket = net.Socket;
const RealServer = net.Server;

export function installNet(): void {
  const module = net as unknown as Record<string, unknown>;
  module.connect = connect as unknown as typeof net.connect;
  module.createConnection = connect as unknown as typeof net.createConnection;
  module.createServer = ((options?: unknown, listener?: (socket: SimSocket) => void) => {
    const callback = typeof options === "function" ? (options as (socket: SimSocket) => void) : listener;
    return new SimServer(callback);
  }) as unknown as typeof net.createServer;
  // Node itself constructs net.Socket for real stdio (fd 1/2): those must stay
  // real sockets. Simulated connections are created by connect()/accept().
  module.Socket = function (this: unknown, options?: { fd?: number }) {
    if (options && typeof options.fd === "number") return new RealSocket(options as never);
    return new SimSocket();
  } as unknown as typeof net.Socket;
  // Node internals (http) call net.Socket.prototype methods on the socket they
  // are given, so the facade must expose the real prototype.
  (module.Socket as unknown as { prototype: object }).prototype = RealSocket.prototype;
  module.Server = function (this: unknown, options?: unknown, listener?: unknown) {
    if (new.target) {
      // Direct construction stays simulated.
      const callback = typeof options === "function" ? options : listener;
      return new SimServer(callback as never);
    }
    // Node's http.Server calls net.Server.call(this, ...): initialize the
    // target with the real net.Server fields, then the http shim overrides
    // listen/close/address on that instance to use the simulated network.
    return (RealServer as unknown as (...args: unknown[]) => void).call(this, options, listener);
  } as unknown as typeof net.Server;
  (module.Server as unknown as { prototype: object }).prototype = RealServer.prototype;

  onEvent("net.accept", accept);
  onEvent("net.connected", route);
  onEvent("net.data", route);
  onEvent("net.end", route);
  onEvent("net.error", route);
}
