import * as fs from "node:fs";
import type { HostResponse, SdkRequest, SimEvent } from "@arinbalyan/groundhog-protocol";

/**
 * Synchronous control channel over two pipe file descriptors.
 *
 * The SDK is single threaded and sends one request at a time, so a blocking
 * read of the next response line is safe: the host always answers (it may take
 * virtual time for a gate, but the host process keeps making progress).
 */
const CTL_IN = Number(process.env.GROUNDHOG_CTL_IN ?? 3);
const CTL_OUT = Number(process.env.GROUNDHOG_CTL_OUT ?? 4);
const realExit = process.exit.bind(process);
// Captured before the fs shims patch these methods: the control channel itself
// must always use the real descriptors.
const realReadSync = fs.readSync.bind(fs);
const realWriteSync = fs.writeSync.bind(fs);

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type SdkRequestInput = DistributiveOmit<SdkRequest, "id">;

let buffer = "";
let nextId = 1;
let currentTime = 0;

export function virtualNow(): number {
  return currentTime;
}

function observeTime(time: number): void {
  if (time > currentTime) currentTime = time;
}

export class HostRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HostRequestError";
  }
}

export function send(request: SdkRequestInput): HostResponse {
  const id = nextId++;
  realWriteSync(CTL_OUT, `${JSON.stringify({ id, ...request })}\n`);
  for (;;) {
    const index = buffer.indexOf("\n");
    if (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim() === "") continue;
      const response = JSON.parse(line) as HostResponse;
      if (response.id !== id) {
        throw new Error(`control channel desync: expected response ${id}, got ${response.id}`);
      }
      observeTime(response.time);
      return response;
    }
    const chunk = Buffer.allocUnsafe(65536);
    const read = realReadSync(CTL_IN, chunk, 0, chunk.length, null);
    if (read <= 0) throw new Error("control channel closed");
    buffer += chunk.toString("utf8", 0, read);
  }
}

export function resultOf<T>(response: HostResponse): T {
  if (response.kind === "result") return response.result as T;
  if (response.kind === "error") throw new HostRequestError(response.error.code, response.error.message);
  if (response.kind === "crash") {
    realExit(0);
  }
  throw new Error(`unexpected control response kind ${response.kind}`);
}

export function grantOf(response: HostResponse): SimEvent {
  if (response.kind === "grant") return response.event;
  if (response.kind === "crash") {
    realExit(0);
  }
  throw new Error(`expected a gate grant, got ${response.kind}`);
}

export function exitProcess(code: number): never {
  realExit(code);
  throw new Error("unreachable");
}
