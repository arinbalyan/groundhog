import dgram = require("node:dgram");
import { EventEmitter } from "node:events";
import type { SimEvent } from "@arinbalyan/groundhog-protocol";
import { HostRequestError, resultOf, send } from "../channel";
import { onEvent, release, retain, runtime } from "../state";

interface RemoteInfo {
  address: string;
  family: "IPv4" | "IPv6";
  port: number;
}

interface AddressInfo {
  address: string;
  family: "IPv4" | "IPv6";
  port: number;
}

const sockets = new Map<number, SimUdpSocket>();
let nextHandle = 1;

function asError(error: unknown): NodeJS.ErrnoException {
  if (error instanceof HostRequestError) {
    return Object.assign(new Error(error.message), { code: error.code }) as NodeJS.ErrnoException;
  }
  return error as NodeJS.ErrnoException;
}

class SimUdpSocket extends EventEmitter {
  readonly handle = nextHandle++;
  private readonly type: "udp4" | "udp6";
  private bound = false;
  private closed = false;
  private port = 0;
  private retained = false;
  private connected: { host: string; port: number } | undefined;

  constructor(type: "udp4" | "udp6" = "udp4", callback?: (message: Buffer, info: RemoteInfo) => void) {
    super();
    this.type = type;
    if (callback) this.on("message", callback);
    sockets.set(this.handle, this);
  }

  bind(port?: number, address?: unknown, callback?: () => void): this {
    if (this.bound) {
      throw Object.assign(new Error("Socket is already bound"), { code: "ERR_SOCKET_ALREADY_BOUND" });
    }
    const cb = typeof address === "function" ? (address as () => void) : callback;
    try {
      const result = resultOf<{ port: number }>(send({ op: "udp.bind", handle: this.handle, port: Number(port) || 0 }));
      this.port = result.port;
      this.bound = true;
      if (!this.retained) {
        this.retained = true;
        retain();
      }
      queueMicrotask(() => {
        this.emit("listening");
        cb?.();
      });
    } catch (error) {
      queueMicrotask(() => this.emit("error", asError(error)));
    }
    return this;
  }

  address(): AddressInfo {
    if (!this.bound) {
      throw Object.assign(new Error("Socket is not running"), { code: "ERR_SOCKET_DGRAM_NOT_RUNNING" });
    }
    const v6 = this.type === "udp6";
    return { address: v6 ? "::" : "0.0.0.0", family: v6 ? "IPv6" : "IPv4", port: this.port };
  }

  send(message: string | Buffer | Uint8Array, ...args: unknown[]): void {
    let offset = 0;
    let length = Buffer.byteLength(message as string);
    let port: number | undefined;
    let address: string | undefined;
    let callback: ((error: Error | null, bytes?: number) => void) | undefined;

    const first = args[0];
    const last = args[args.length - 1];
    if (typeof last === "function") callback = last as (error: Error | null, bytes?: number) => void;

    if (typeof first === "number" && typeof args[1] === "number" && typeof args[2] === "number") {
      offset = first;
      length = args[1];
      port = args[2];
      if (typeof args[3] === "string") address = args[3];
    } else if (typeof first === "number") {
      port = first;
      if (typeof args[1] === "string") address = args[1];
    }

    const targetPort = port ?? this.connected?.port;
    const targetHost = address ?? this.connected?.host ?? "localhost";
    if (targetPort === undefined) {
      queueMicrotask(() => callback?.(Object.assign(new Error("Port is required"), { code: "ERR_SOCKET_BAD_PORT" })));
      return;
    }
    if (!this.bound) this.bind(0);

    const data = Buffer.isBuffer(message)
      ? message.subarray(offset, offset + length)
      : Buffer.from(message as string).subarray(offset, offset + length);
    try {
      resultOf(send({ op: "udp.send", handle: this.handle, host: targetHost, port: targetPort, data: data.toString("base64") }));
      queueMicrotask(() => callback?.(null, data.length));
    } catch (error) {
      queueMicrotask(() => callback?.(asError(error)));
    }
  }

  close(callback?: () => void): void {
    if (this.closed) {
      queueMicrotask(() => callback?.());
      return;
    }
    this.closed = true;
    sockets.delete(this.handle);
    try {
      resultOf(send({ op: "udp.close", handle: this.handle }));
    } catch {
      // already gone on the host
    }
    if (this.retained) {
      this.retained = false;
      release();
    }
    queueMicrotask(() => {
      this.emit("close");
      callback?.();
    });
  }

  connect(port: number, address?: string, callback?: () => void): void {
    this.connected = { host: address ?? "localhost", port };
    queueMicrotask(() => {
      this.emit("connect");
      callback?.();
    });
  }

  disconnect(): void {
    this.connected = undefined;
  }

  setBroadcast(): void {}
  setTTL(): void {}
  setMulticastTTL(): void {}
  setMulticastLoopback(): void {}
  setMulticastInterface(): void {}
  addMembership(): void {}
  dropMembership(): void {}

  ref(): this {
    return this;
  }

  unref(): this {
    return this;
  }

  receive(event: Extract<SimEvent, { type: "udp.message" }>): void {
    const info: RemoteInfo = {
      address: event.remoteNode === runtime.nodeId ? "127.0.0.1" : event.remoteNode,
      family: this.type === "udp6" ? "IPv6" : "IPv4",
      port: event.remotePort,
    };
    this.emit("message", Buffer.from(event.data, "base64"), info);
  }
}

function route(event: SimEvent): void {
  if (event.type === "udp.message") sockets.get(event.handle)?.receive(event);
}

export function installDgram(): void {
  const module = dgram as unknown as Record<string, unknown>;
  module.createSocket = ((type: "udp4" | "udp6", callback?: (message: Buffer, info: RemoteInfo) => void) =>
    new SimUdpSocket(type, callback)) as unknown as typeof dgram.createSocket;
  module.Socket = SimUdpSocket as unknown as typeof dgram.Socket;
  onEvent("udp.message", route);
}
