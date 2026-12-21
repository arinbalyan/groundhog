import { describe, expect, it } from "vitest";
import { DEFAULT_FAULTS, type TraceFile } from "@arinbalyan/groundhog-protocol";
import { renderTraceHtml, summarizeTrace } from "./index";

const trace: TraceFile = {
  header: {
    type: "header",
    version: 1,
    scenario: {
      name: "demo",
      seed: 7,
      maxTimeMs: 1000,
      maxSteps: 100,
      cwd: ".",
      nodes: [],
      faults: DEFAULT_FAULTS,
      files: {},
    },
    seed: 7,
    faults: [],
    maxTimeMs: 1000,
  },
  events: [
    { type: "event", t: 0, seq: 0, kind: "sched.grant", node: "a", data: {} },
    { type: "event", t: 1, seq: 1, kind: "net.send", node: "a", data: { to: "b" } },
    { type: "event", t: 2, seq: 2, kind: "sched.grant", node: "b", data: {} },
  ],
  result: {
    type: "result",
    status: "failed",
    failure: { kind: "check", message: "ack lost", check: "durable <ack>", node: "a" },
    simTimeMs: 2,
    steps: 3,
    hash: "deadbeefdeadbeef",
  },
};

describe("viewer", () => {
  it("summarizes a trace for the terminal", () => {
    const lines = summarizeTrace(trace);
    expect(lines).toContain("scenario  demo");
    expect(lines).toContain("seed      7");
    expect(lines).toContain("status    failed (check)");
    expect(lines.some((line) => line.includes("ack lost"))).toBe(true);
    expect(lines.some((line) => line.includes("sched.grant×2"))).toBe(true);
  });

  it("renders standalone HTML with the trace embedded", () => {
    const html = renderTraceHtml(trace);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("Groundhog trace: demo seed 7");
    expect(html).toContain("durable &lt;ack&gt;");
    expect(html).toContain("net.send");
    expect(html).not.toContain("</script><script>");
  });

  it("escapes a closing script tag in embedded data", () => {
    const hostile: TraceFile = {
      ...trace,
      result: { ...trace.result, failure: { kind: "check", message: "</script><script>alert(1)</script>" } },
    };
    const html = renderTraceHtml(hostile);
    expect(html).not.toContain("</script><script>alert(1)</script>");
  });
});
