import http2 = require("node:http2");
import net = require("node:net");
import { HttpSocket, type SimLike } from "./http";

/**
 * Bridges Node's real HTTP/2 implementation to the simulated network. TLS is
 * not modeled, so secure servers and clients run the plaintext h2c protocol
 * inside the virtual world (like the https shim).
 */
export function installHttp2(): void {
  const module = http2 as unknown as Record<string, unknown>;
  const realCreateServer = http2.createServer.bind(http2);
  const realConnect = http2.connect.bind(http2);

  const wrapServer = (server: http2.Http2Server): http2.Http2Server => {
    let simServer: net.Server | undefined;
    Object.defineProperty(server, "listening", {
      configurable: true,
      get: () => Boolean(simServer?.listening),
    });
    (server as unknown as { listen: unknown }).listen = ((...args: unknown[]) => {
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
    }) as typeof server.listen;
    (server as unknown as { close: unknown }).close = ((callback?: (error?: Error) => void) => {
      const done = (): void => {
        server.emit("close");
        callback?.();
      };
      if (simServer) simServer.close(done);
      else queueMicrotask(done);
      return server;
    }) as typeof server.close;
    (server as unknown as { address: unknown }).address = (() =>
      simServer ? simServer.address() : null) as typeof server.address;
    return server;
  };

  module.createServer = ((options?: unknown, handler?: unknown) =>
    wrapServer(
      typeof options === "function" ? realCreateServer(options as never) : realCreateServer(options as never, handler as never),
    )) as unknown as typeof http2.createServer;
  // TLS is not modeled: a "secure" server is the plaintext h2c server, the
  // same way the https shim aliases http.
  module.createSecureServer = ((options?: unknown, handler?: unknown) =>
    wrapServer(
      typeof options === "function" ? realCreateServer(options as never) : realCreateServer(options as never, handler as never),
    )) as unknown as typeof http2.createSecureServer;

  module.connect = ((authority: string | URL, options?: unknown, listener?: unknown) => {
    const url = new URL(String(authority));
    const opts = (typeof options === "function" ? {} : (options ?? {})) as http2.ClientSessionOptions;
    const callback = (typeof options === "function" ? options : listener) as (() => void) | undefined;
    const target = `http://${url.host}`;
    const port = url.port ? Number(url.port) : 80;
    return realConnect(
      target,
      {
        ...opts,
        createConnection: () => new HttpSocket(net.connect(port, url.hostname) as unknown as SimLike) as unknown as net.Socket,
      } as http2.ClientSessionOptions,
      callback,
    );
  }) as unknown as typeof http2.connect;
}
