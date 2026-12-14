import type { Prng } from "./prng";
import type { NetFaultDecision, OutboundEvent, SimEnv } from "./env";

export class NetworkError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "NetworkError";
  }
}

interface Listener {
  node: string;
  handle: number;
  port: number;
}

interface Direction {
  nextSeq: number;
  ended: boolean;
}

interface Connection {
  id: number;
  client: string;
  server: string;
  clientHandle: number;
  serverHandle: number;
  open: boolean;
  dirs: Map<string, Direction>;
}

/**
 * Simulated reliable byte stream over a lossy, partitionable network.
 *
 * Data carries a per-direction stream sequence number. The lower layer may
 * drop, duplicate, delay or partition; the receiver reassembles in order, so
 * the app sees TCP semantics while the trace shows the underlying chaos.
 */
export class SimNetwork {
  private readonly listeners = new Map<string, Listener>();
  private readonly conns = new Map<number, Connection>();
  private nextConn = 1;
  private messageId = 0;

  constructor(
    private readonly env: SimEnv,
    private readonly rng: Prng,
    private readonly latency: { minMs: number; maxMs: number },
  ) {}

  listen(node: string, handle: number, port: number): void {
    const key = `${node}:${port}`;
    if (this.listeners.has(key)) throw new NetworkError("EADDRINUSE", `port ${port} already in use on ${node}`);
    this.listeners.set(key, { node, handle, port });
    this.env.trace("net.listen", node, { port });
  }

  closeServer(node: string, handle: number): void {
    for (const [key, listener] of this.listeners) {
      if (listener.node === node && listener.handle === handle) {
        this.listeners.delete(key);
        this.env.trace("net.close-server", node, { port: listener.port });
      }
    }
  }

  connect(node: string, handle: number, host: string, port: number): number {
    const target = this.env.resolveHost(host);
    if (!target) throw new NetworkError("ENOTFOUND", `cannot resolve host ${host}`);
    const listener = this.listeners.get(`${target}:${port}`);
    if (!listener) throw new NetworkError("ECONNREFUSED", `connection refused to ${target}:${port}`);
    const id = this.nextConn++;
    const conn: Connection = {
      id,
      client: node,
      server: target,
      clientHandle: handle,
      serverHandle: listener.handle,
      open: true,
      dirs: new Map(),
    };
    this.conns.set(id, conn);
    this.env.trace("net.connect", node, { to: target, port });
    const delay = this.latencyMs();
    this.env.schedule(delay, () => {
      if (!conn.open) return;
      this.env.deliver(target, {
        type: "net.accept",
        serverHandle: conn.serverHandle,
        connId: id,
        remoteNode: node,
        remotePort: port,
        side: "server",
      });
      this.env.deliver(node, { type: "net.connected", connId: id, side: "client" });
      this.env.trace("net.accepted", target, { from: node, connId: id });
    });
    return id;
  }

  write(connId: number, from: "client" | "server", data: string): number {
    const conn = this.mustConn(connId);
    if (!conn.open) throw new NetworkError("EPIPE", "connection is closed");
    const toSide = from === "client" ? "server" : "client";
    const to = toSide === "server" ? conn.server : conn.client;
    const dirKey = `${from}->${toSide}`;
    let dir = conn.dirs.get(dirKey);
    if (!dir) {
      dir = { nextSeq: 0, ended: false };
      conn.dirs.set(dirKey, dir);
    }
    if (dir.ended) throw new NetworkError("EPIPE", "stream has ended");
    const seq = dir.nextSeq++;
    const messageId = ++this.messageId;
    const sender = from === "client" ? conn.client : conn.server;
    const decision = this.env.netFault(messageId, sender, to);
    this.env.trace("net.send", sender, { to, bytes: Buffer.byteLength(data), seq });
    this.scheduleDelivery(conn, sender, to, { type: "net.data", connId, side: toSide, data, streamSeq: seq }, decision, false);
    return Buffer.byteLength(data);
  }

  end(connId: number, from: "client" | "server"): void {
    const conn = this.mustConn(connId);
    if (!conn.open) return;
    const toSide = from === "client" ? "server" : "client";
    const to = toSide === "server" ? conn.server : conn.client;
    const dirKey = `${from}->${toSide}`;
    let dir = conn.dirs.get(dirKey);
    if (!dir) {
      dir = { nextSeq: 0, ended: false };
      conn.dirs.set(dirKey, dir);
    }
    if (dir.ended) return;
    dir.ended = true;
    const seq = dir.nextSeq++;
    const sender = from === "client" ? conn.client : conn.server;
    this.scheduleDelivery(
      conn,
      sender,
      to,
      { type: "net.end", connId, side: toSide, streamSeq: seq },
      { drop: false, duplicate: false, extraDelayMs: 0 },
      false,
    );
    this.env.trace("net.end", sender, { connId });
  }

  destroy(connId: number, from: "client" | "server"): void {
    const conn = this.conns.get(connId);
    if (!conn || !conn.open) return;
    conn.open = false;
    const toSide = from === "client" ? "server" : "client";
    const to = toSide === "server" ? conn.server : conn.client;
    this.env.deliver(to, { type: "net.error", connId, side: toSide, code: "ECONNRESET", message: "connection destroyed" });
    this.env.trace("net.destroy", from === "client" ? conn.client : conn.server, { connId });
  }

  onNodeCrash(node: string): void {
    for (const [key, listener] of this.listeners) {
      if (listener.node === node) this.listeners.delete(key);
    }
    for (const conn of this.conns.values()) {
      if (!conn.open || (conn.client !== node && conn.server !== node)) continue;
      conn.open = false;
      const peer = conn.client === node ? conn.server : conn.client;
      const sides = conn.client === conn.server ? (["client", "server"] as const) : [conn.client === node ? "server" : "client"] as const;
      for (const side of sides) {
        this.env.deliver(peer, {
          type: "net.error",
          connId: conn.id,
          side,
          code: "ECONNRESET",
          message: `peer ${node} crashed`,
        });
      }
      this.env.trace("net.reset", peer, { connId: conn.id, peer: node });
    }
  }

  private mustConn(connId: number): Connection {
    const conn = this.conns.get(connId);
    if (!conn) throw new NetworkError("EBADF", `unknown connection ${connId}`);
    return conn;
  }

  private latencyMs(): number {
    const { minMs, maxMs } = this.latency;
    return minMs + this.rng.int(Math.max(1, maxMs - minMs + 1));
  }

  private scheduleDelivery(
    conn: Connection,
    from: string,
    to: string,
    event: OutboundEvent,
    decision: NetFaultDecision,
    retried: boolean,
  ): void {
    const delay = this.latencyMs() + decision.extraDelayMs;
    this.env.schedule(delay, () => {
      if (!conn.open) return;
      if (this.env.isPartitioned(from, to)) {
        this.env.trace("net.blocked", from, { to, connId: conn.id });
        this.env.schedule(50, () => this.scheduleDelivery(conn, from, to, event, decision, retried));
        return;
      }
      if (decision.drop && !retried) {
        this.env.trace("net.drop", from, { to, connId: conn.id });
        this.env.schedule(100, () => this.scheduleDelivery(conn, from, to, event, decision, true));
        return;
      }
      this.env.deliver(to, event);
      this.env.trace("net.deliver", to, { from, connId: conn.id });
      if (decision.duplicate) {
        this.env.schedule(5, () => {
          if (conn.open) {
            this.env.deliver(to, event);
            this.env.trace("net.duplicate", to, { from, connId: conn.id });
          }
        });
      }
    });
  }
}
