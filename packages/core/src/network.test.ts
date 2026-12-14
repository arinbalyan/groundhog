import { describe, expect, it } from "vitest";
import type { NetFaultDecision, OutboundEvent, SimEnv } from "./env";
import { NetworkError, SimNetwork } from "./network";
import { Prng } from "./prng";

interface Delivery {
  node: string;
  event: OutboundEvent;
}

class FakeEnv implements SimEnv {
  time = 0;
  deliveries: Delivery[] = [];
  traces: string[] = [];
  faults: NetFaultDecision = { drop: false, duplicate: false, extraDelayMs: 0 };
  partitioned = new Set<string>();
  private queue: Array<{ at: number; action: () => void }> = [];

  now(): number {
    return this.time;
  }

  schedule(delayMs: number, action: () => void): void {
    this.queue.push({ at: this.time + delayMs, action });
  }

  trace(kind: string): void {
    this.traces.push(kind);
  }

  deliver(node: string, event: OutboundEvent): void {
    this.deliveries.push({ node, event });
  }

  netFault(): NetFaultDecision {
    return this.faults;
  }

  isPartitioned(a: string, b: string): boolean {
    return this.partitioned.has([a, b].sort().join("|"));
  }

  resolveHost(host: string): string | undefined {
    return host === "server" || host === "client" ? host : undefined;
  }

  runAll(): void {
    let guard = 0;
    while (this.queue.length > 0) {
      if (++guard > 1000) throw new Error("scheduler did not settle");
      this.queue.sort((a, b) => a.at - b.at);
      const next = this.queue.shift()!;
      this.time = next.at;
      next.action();
    }
  }

  data(node: string): Array<{ data: string; streamSeq: number }> {
    return this.deliveries
      .filter((d) => d.node === node && d.event.type === "net.data")
      .map((d) => d.event as { data: string; streamSeq: number });
  }
}

function setup(): { env: FakeEnv; net: SimNetwork } {
  const env = new FakeEnv();
  const net = new SimNetwork(env, new Prng(1), { minMs: 1, maxMs: 1 });
  return { env, net };
}

describe("SimNetwork", () => {
  it("accepts and connects", () => {
    const { env, net } = setup();
    net.listen("server", 10, 4000);
    const connId = net.connect("client", 20, "server", 4000);
    env.runAll();
    expect(env.deliveries).toEqual([
      { node: "server", event: expect.objectContaining({ type: "net.accept", connId, serverHandle: 10, side: "server" }) },
      { node: "client", event: { type: "net.connected", connId, side: "client" } },
    ]);
  });

  it("rejects unknown hosts and closed ports", () => {
    const { net } = setup();
    expect(() => net.connect("client", 20, "nope", 1)).toThrow(NetworkError);
    expect(() => net.connect("client", 20, "server", 1)).toThrow(/refused/);
  });

  it("rejects a duplicate listen", () => {
    const { net } = setup();
    net.listen("server", 10, 4000);
    expect(() => net.listen("server", 11, 4000)).toThrow(/in use/);
  });

  it("delivers ordered stream sequence numbers", () => {
    const { env, net } = setup();
    net.listen("server", 10, 4000);
    const connId = net.connect("client", 20, "server", 4000);
    net.write(connId, "client", "a");
    net.write(connId, "client", "b");
    env.runAll();
    expect(env.data("server")).toEqual([
      { type: "net.data", connId, side: "server", data: "a", streamSeq: 0 },
      { type: "net.data", connId, side: "server", data: "b", streamSeq: 1 },
    ]);
  });

  it("retransmits dropped messages", () => {
    const { env, net } = setup();
    net.listen("server", 10, 4000);
    const connId = net.connect("client", 20, "server", 4000);
    env.runAll();
    env.faults = { drop: true, duplicate: false, extraDelayMs: 0 };
    net.write(connId, "client", "lost-then-found");
    const before = env.time;
    env.runAll();
    expect(env.data("server")).toHaveLength(1);
    expect(env.time).toBeGreaterThanOrEqual(before + 100);
  });

  it("duplicates messages when asked", () => {
    const { env, net } = setup();
    net.listen("server", 10, 4000);
    const connId = net.connect("client", 20, "server", 4000);
    env.runAll();
    env.faults = { drop: false, duplicate: true, extraDelayMs: 0 };
    net.write(connId, "client", "twice");
    env.runAll();
    expect(env.data("server")).toEqual([
      { type: "net.data", connId, side: "server", data: "twice", streamSeq: 0 },
      { type: "net.data", connId, side: "server", data: "twice", streamSeq: 0 },
    ]);
  });

  it("holds messages through a partition and delivers afterwards", () => {
    const { env, net } = setup();
    net.listen("server", 10, 4000);
    const connId = net.connect("client", 20, "server", 4000);
    env.runAll();
    env.partitioned.add("client|server");
    net.write(connId, "client", "held");
    env.schedule(50, () => env.partitioned.clear());
    env.runAll();
    expect(env.data("server")).toHaveLength(1);
    expect(env.traces).toContain("net.blocked");
  });

  it("resets peers and frees listeners on crash", () => {
    const { env, net } = setup();
    net.listen("server", 10, 4000);
    const connId = net.connect("client", 20, "server", 4000);
    env.runAll();
    net.onNodeCrash("server");
    expect(env.deliveries).toContainEqual({
      node: "client",
      event: { type: "net.error", connId, side: "client", code: "ECONNRESET", message: "peer server crashed" },
    });
    expect(() => net.listen("server", 10, 4000)).not.toThrow();
  });

  it("closes a connection on destroy", () => {
    const { env, net } = setup();
    net.listen("server", 10, 4000);
    const connId = net.connect("client", 20, "server", 4000);
    env.runAll();
    net.destroy(connId, "client");
    expect(env.deliveries).toContainEqual({
      node: "server",
      event: { type: "net.error", connId, side: "server", code: "ECONNRESET", message: "connection destroyed" },
    });
    expect(() => net.write(connId, "client", "x")).toThrow(/closed/);
  });
});

describe("SimNetwork UDP", () => {
  it("delivers datagrams between bound endpoints", () => {
    const { env, net } = setup();
    net.udpBind("server", 10, 5000);
    net.udpBind("client", 20, 5001);
    expect(net.udpSend("client", 20, "server", 5000, "aGk=")).toBe(2);
    env.runAll();
    expect(env.deliveries).toEqual([
      {
        node: "server",
        event: { type: "udp.message", handle: 10, remoteNode: "client", remotePort: 5001, data: "aGk=" },
      },
    ]);
  });

  it("drops a datagram instead of retransmitting it", () => {
    const { env, net } = setup();
    env.faults = { drop: true, duplicate: false, extraDelayMs: 0 };
    net.udpBind("server", 10, 5000);
    net.udpBind("client", 20, 5001);
    net.udpSend("client", 20, "server", 5000, "aGk=");
    env.runAll();
    expect(env.deliveries).toEqual([]);
    expect(env.traces).toContain("udp.drop");
  });

  it("duplicates a datagram when the fault says so", () => {
    const { env, net } = setup();
    env.faults = { drop: false, duplicate: true, extraDelayMs: 0 };
    net.udpBind("server", 10, 5000);
    net.udpBind("client", 20, 5001);
    net.udpSend("client", 20, "server", 5000, "aGk=");
    env.runAll();
    expect(env.deliveries.filter((d) => d.event.type === "udp.message")).toHaveLength(2);
  });

  it("drops datagrams across a partition", () => {
    const { env, net } = setup();
    env.partitioned.add(["client", "server"].sort().join("|"));
    net.udpBind("server", 10, 5000);
    net.udpBind("client", 20, 5001);
    net.udpSend("client", 20, "server", 5000, "aGk=");
    env.runAll();
    expect(env.deliveries).toEqual([]);
    expect(env.traces).toContain("udp.blocked");
  });

  it("rejects a second bind on the same port", () => {
    const { net } = setup();
    net.udpBind("server", 10, 5000);
    expect(() => net.udpBind("server", 11, 5000)).toThrow(NetworkError);
  });

  it("removes endpoints when a node crashes", () => {
    const { env, net } = setup();
    net.udpBind("server", 10, 5000);
    net.udpBind("client", 20, 5001);
    net.onNodeCrash("server");
    net.udpSend("client", 20, "server", 5000, "aGk=");
    env.runAll();
    expect(env.deliveries).toEqual([]);
    expect(env.traces).toContain("udp.unreachable");
  });
});
