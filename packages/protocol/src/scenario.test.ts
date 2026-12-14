import { describe, expect, it } from "vitest";
import { ScenarioError, expandNodeIds, parseScenario } from "./scenario";

const base = {
  name: "demo",
  seed: 3,
  nodes: [{ id: "server", command: ["node", "server.js"] }],
};

describe("parseScenario", () => {
  it("fills defaults for faults and files", () => {
    const scenario = parseScenario(base);
    expect(scenario.seed).toBe(3);
    expect(scenario.nodes[0].count).toBe(1);
    expect(scenario.nodes[0].restart).toBe(true);
    expect(scenario.files).toEqual({});
    expect(scenario.faults.crash).toBeGreaterThan(0);
    expect(scenario.faults.diskLatency.fsyncMs).toBeGreaterThan(0);
  });

  it("rejects unknown keys with a helpful error", () => {
    expect(() => parseScenario({ ...base, seeed: 1 })).toThrow(ScenarioError);
    expect(() => parseScenario({ ...base, seeed: 1 })).toThrow(/unknown field "seeed"/);
  });

  it("rejects an empty node list", () => {
    expect(() => parseScenario({ ...base, nodes: [] })).toThrow(/nodes/);
  });

  it("rejects a non-numeric seed", () => {
    expect(() => parseScenario({ ...base, seed: "one" })).toThrow(/seed/);
  });

  it("rejects a negative time budget", () => {
    expect(() => parseScenario({ ...base, maxTimeMs: -1 })).toThrow(/maxTimeMs/);
  });

  it("parses ioCostMs", () => {
    expect(parseScenario({ ...base, faults: { ioCostMs: 2 } }).faults.ioCostMs).toBe(2);
    expect(() => parseScenario({ ...base, faults: { ioCostMs: -1 } })).toThrow(/ioCostMs/);
  });

  it("validates network latency ordering", () => {
    expect(() => parseScenario({ ...base, faults: { networkLatency: { minMs: 10, maxMs: 1 } } })).toThrow(/maxMs/);
  });

  it("is deterministic: parsing twice yields the same value", () => {
    expect(JSON.stringify(parseScenario(base))).toBe(JSON.stringify(parseScenario(base)));
  });
});

describe("expandNodeIds", () => {
  it("expands counts and {{index}} templates", () => {
    const scenario = parseScenario({
      ...base,
      nodes: [{ id: "worker-{{index}}", count: 3, command: ["node", "w.js"] }],
    });
    expect(expandNodeIds(scenario.nodes[0])).toEqual(["worker-0", "worker-1", "worker-2"]);
  });

  it("suffixes duplicate single ids when count > 1", () => {
    const scenario = parseScenario({ ...base, nodes: [{ id: "worker", count: 2, command: ["node", "w.js"] }] });
    expect(expandNodeIds(scenario.nodes[0])).toEqual(["worker-0", "worker-1"]);
  });
});
