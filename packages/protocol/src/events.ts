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
    }
  | { seq: number; time: number; type: "net.connected"; connId: number }
  | { seq: number; time: number; type: "net.data"; connId: number; data: string; streamSeq: number }
  | { seq: number; time: number; type: "net.end"; connId: number; streamSeq: number }
  | { seq: number; time: number; type: "net.error"; connId: number; code: string; message: string }
  | { seq: number; time: number; type: "shutdown"; reason: string };
