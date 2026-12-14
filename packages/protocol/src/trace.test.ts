import { describe, expect, it } from "vitest";
import { TRACE_VERSION } from "./version";
import { TraceError, failureSignature, parseTrace } from "./trace";

const header = {
  type: "header",
  version: TRACE_VERSION,
  scenario: { name: "demo", seed: 1, maxTimeMs: 1000, maxSteps: 10, nodes: [], faults: {}, files: {} },
  seed: 1,
  faults: [],
  maxTimeMs: 1000,
};
const event = { type: "event", t: 5, seq: 0, kind: "sched.grant", node: "a", data: { event: "start" } };
const result = { type: "result", status: "passed", simTimeMs: 5, steps: 1, hash: "abc" };

const lines = (...records: unknown[]): string => records.map((record) => JSON.stringify(record)).join("\n");

describe("parseTrace", () => {
  it("parses header, events and result", () => {
    const trace = parseTrace(lines(header, event, result));
    expect(trace.header.seed).toBe(1);
    expect(trace.events).toHaveLength(1);
    expect(trace.result.status).toBe("passed");
  });

  it("rejects invalid JSON with the line number", () => {
    expect(() => parseTrace(lines(header, "{nope") )).toThrow(TraceError);
    expect(() => parseTrace(lines(header, "{nope"))).toThrow(/line 2/);
  });

  it("rejects an event before the header", () => {
    expect(() => parseTrace(lines(event, header, result))).toThrow(/event before header/);
  });

  it("rejects an event after the result", () => {
    expect(() => parseTrace(lines(header, result, event))).toThrow(/event after result/);
  });

  it("rejects a missing result", () => {
    expect(() => parseTrace(lines(header, event))).toThrow(/missing result/);
  });

  it("rejects a duplicate header", () => {
    expect(() => parseTrace(lines(header, header, result))).toThrow(/duplicate header/);
  });

  it("rejects an unsupported version", () => {
    expect(() => parseTrace(lines({ ...header, version: 99 }, result))).toThrow(/unsupported trace version/);
  });
});

describe("failureSignature", () => {
  it("is stable for the same check", () => {
    const failure = { kind: "check" as const, message: "check failed: durable", check: "durable" };
    expect(failureSignature(failure)).toBe(failureSignature({ ...failure }));
    expect(failureSignature(failure)).toBe("check:durable");
  });

  it("distinguishes different failures", () => {
    expect(failureSignature({ kind: "deadlock", message: "no runnable node" })).not.toBe(
      failureSignature({ kind: "check", message: "x", check: "y" }),
    );
  });
});
