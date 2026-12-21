/** Which end of a connection an event is addressed to. */
export type NetSide = "client" | "server";

/** Asynchronous events delivered from the host to the SDK over the event pipe. */
export type SimEvent =
  | { seq: number; time: number; type: "start" }
  | { seq: number; time: number; type: "timer"; timerId: number }
  | {
      seq: number;
      time: number;
      type: "net.accept";
      serverHandle: number;
      connId: number;
      remoteNode: string;
      remotePort: number;
      side: "server";
    }
  | { seq: number; time: number; type: "net.connected"; connId: number; side: "client" }
  | { seq: number; time: number; type: "net.data"; connId: number; side: NetSide; data: string; streamSeq: number }
  | { seq: number; time: number; type: "net.end"; connId: number; side: NetSide; streamSeq: number }
  | { seq: number; time: number; type: "net.error"; connId: number; side: NetSide; code: string; message: string }
  | {
      seq: number;
      time: number;
      type: "udp.message";
      handle: number;
      remoteNode: string;
      remotePort: number;
      data: string;
    }
  | { seq: number; time: number; type: "child.stdout"; handle: number; data: string }
  | { seq: number; time: number; type: "child.stderr"; handle: number; data: string }
  | { seq: number; time: number; type: "child.exit"; handle: number; code: number | null; signal: string | null }
  | { seq: number; time: number; type: "child.message"; handle: number; message: unknown }
  | { seq: number; time: number; type: "child.stdin"; handle: number; data: string }
  | { seq: number; time: number; type: "child.stdinEnd"; handle: number }
  | { seq: number; time: number; type: "shutdown"; reason: string };
