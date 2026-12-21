import type { NetSide, SimEvent } from "./events";

export type FsCall =
  | { name: "open"; path: string; flags: string; mode?: number }
  | { name: "read"; fd: number; length: number; position: number | null }
  | { name: "write"; fd: number; data: string; position: number | null }
  | { name: "fsync"; fd: number }
  | { name: "close"; fd: number }
  | { name: "stat"; path: string }
  | { name: "lstat"; path: string }
  | { name: "fstat"; fd: number }
  | { name: "symlink"; target: string; path: string }
  | { name: "readlink"; path: string }
  | { name: "realpath"; path: string }
  | { name: "truncate"; path: string; length: number }
  | { name: "ftruncate"; fd: number; length: number }
  | { name: "readdir"; path: string }
  | { name: "mkdir"; path: string; recursive: boolean }
  | { name: "rmdir"; path: string }
  | { name: "unlink"; path: string }
  | { name: "rename"; from: string; to: string }
  | { name: "readFile"; path: string }
  | { name: "readFileFd"; fd: number }
  | { name: "writeFile"; path: string; data: string }
  | { name: "appendFile"; path: string; data: string }
  | { name: "exists"; path: string };

export interface FsStat {
  size: number;
  mtimeMs: number;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  /** Stable, path-derived inode number (real values never enter the trace). */
  ino: number;
  /** Simulated ownership: always the same ids so traces do not depend on the machine. */
  uid: number;
  gid: number;
}

export type SdkRequest =
  | { id: number; op: "hello"; version: number; nodeId: string; pid: number; argv: string[] }
  | { id: number; op: "gate" }
  | { id: number; op: "random"; count: number }
  | { id: number; op: "randomBytes"; count: number }
  | { id: number; op: "timer.set"; timerId: number; delayMs: number; repeat: boolean }
  | { id: number; op: "timer.clear"; timerId: number }
  | { id: number; op: "net.listen"; handle: number; port: number; host?: string }
  | { id: number; op: "net.connect"; handle: number; host: string; port: number }
  | { id: number; op: "net.write"; connId: number; side: NetSide; data: string }
  | { id: number; op: "net.end"; connId: number; side: NetSide }
  | { id: number; op: "net.destroy"; connId: number; side: NetSide }
  | { id: number; op: "net.closeServer"; handle: number }
  | { id: number; op: "dns.lookup"; hostname: string }
  | { id: number; op: "child.run"; command: string[]; cwd?: string; env?: Record<string, string>; input?: string }
  | { id: number; op: "child.spawn"; handle: number; command: string[]; cwd?: string; env?: Record<string, string>; ipc: boolean }
  | { id: number; op: "child.write"; handle: number; data: string }
  | { id: number; op: "child.end"; handle: number }
  | { id: number; op: "child.kill"; handle: number; signal: string }
  | { id: number; op: "child.send"; handle: number; message: unknown }
  | { id: number; op: "child.stdout"; handle: number; data: string }
  | { id: number; op: "child.stderr"; handle: number; data: string }
  | { id: number; op: "udp.bind"; handle: number; port: number }
  | { id: number; op: "udp.send"; handle: number; host: string; port: number; data: string }
  | { id: number; op: "udp.close"; handle: number }
  | { id: number; op: "fs"; call: FsCall; sync: boolean }
  | { id: number; op: "log"; level: "log" | "info" | "warn" | "error"; message: string }
  | { id: number; op: "check"; name: string; ok: boolean; details?: unknown }
  | { id: number; op: "buggify"; tag: string; probability?: number }
  | { id: number; op: "done"; code: number };

export interface HostError {
  code: string;
  message: string;
}

export type HostResponse =
  | { id: number; kind: "result"; result: unknown; time: number }
  | { id: number; kind: "error"; error: HostError; time: number }
  | { id: number; kind: "grant"; event: SimEvent; time: number }
  | { id: number; kind: "crash"; reason: string; time: number };

export function isGrant(response: HostResponse): response is Extract<HostResponse, { kind: "grant" }> {
  return response.kind === "grant";
}

export function isCrash(response: HostResponse): response is Extract<HostResponse, { kind: "crash" }> {
  return response.kind === "crash";
}
