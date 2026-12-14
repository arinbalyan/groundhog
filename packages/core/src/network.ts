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

interface UdpEndpoint {
  node: string;
  handle: number;
  port: number;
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
  private readonly udp = new Map<string, UdpEndpoint>();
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
    if (!listener) {
      this.env.trace("net.refused", node, { to: target, port });
      throw new NetworkError("ECONNREFUSED", `connection refused to ${target}:${port}`);
    }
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
    for (const [key, endpoint] of this.udp) {
      if (endpoint.node === node) this.udp.delete(key);
    }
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

  udpBind(node: string, handle: number, port: number): void {
    const key = `${node}:${port}`;
    if (this.udp.has(key)) throw new NetworkError("EADDRINUSE", `port ${port} already in use on ${node}`);
    this.udp.set(key, { node, handle, port });
    this.env.trace("udp.bind", node, { port });
  }

  udpClose(node: string, handle: number): void {
    for (const [key, endpoint] of this.udp) {
      if (endpoint.node === node && endpoint.handle === handle) {
        this.udp.delete(key);
        this.env.trace("udp.close", node, { port: endpoint.port });
      }
    }
  }

  udpSend(node: string, handle: number, host: string, port: number, data: string): number {
    const target = this.env.resolveHost(host);
    if (!target) throw new NetworkError("ENOTFOUND", `cannot resolve host ${host}`);
    const sender = [...this.udp.values()].find((endpoint) => endpoint.node === node && endpoint.handle === handle);
    if (!sender) throw new NetworkError("EBADF", `UDP socket ${handle} is not bound`);
    const messageId = ++this.messageId;
    const decision = this.env.netFault(messageId, node, target);
    const bytes = Buffer.from(data, "base64").length;
    this.env.trace("udp.send", node, { to: target, port, bytes });
    this.scheduleDatagram(node, target, port, sender.port, data, decision, false);
    return bytes;
  }

  private scheduleDatagram(
    from: string,
    to: string,
    port: number,
    fromPort: number,
    data: string,
    decision: NetFaultDecision,
    retried: boolean,
  ): void {
    const delay = this.latencyMs() + decision.extraDelayMs;
    this.env.schedule(delay, () => {
      if (this.env.isPartitioned(from, to)) {
        this.env.trace("udp.blocked", from, { to, port });
        return;
      }
      if (decision.drop && !retried) {
        this.env.trace("udp.drop", from, { to, port });
        return;
      }
      const peer = this.udp.get(`${to}:${port}`);
      if (!peer) {
        this.env.trace("udp.unreachable", from, { to, port });
        return;
      }
      this.env.deliver(peer.node, {
        type: "udp.message",
        handle: peer.handle,
        remoteNode: from,
        remotePort: fromPort,
        data,
      });
      this.env.trace("udp.deliver", peer.node, { from, port });
      if (decision.duplicate) {
        this.env.schedule(5, () => {
          const again = this.udp.get(`${to}:${port}`);
          if (!again) return;
          this.env.deliver(again.node, {
            type: "udp.message",
            handle: again.handle,
            remoteNode: from,
            remotePort: fromPort,
            data,
          });
          this.env.trace("udp.duplicate", again.node, { from, port });
        });
      }
    });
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
