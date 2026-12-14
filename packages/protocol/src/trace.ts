import type { Fault, Scenario } from "./scenario";
import { TRACE_VERSION } from "./version";

export type FailureKind = "check" | "exception" | "exit" | "timeout" | "deadlock" | "internal";

export interface FailureInfo {
  kind: FailureKind;
  message: string;
  node?: string;
  check?: string;
  time?: number;
  details?: unknown;
}

export interface TraceHeader {
  type: "header";
  version: number;
  scenario: Scenario;
  seed: number;
  faults: Fault[];
  maxTimeMs: number;
}

export interface TraceEvent {
  type: "event";
  /** Virtual time in milliseconds. */
  t: number;
  /** Monotonic sequence number within the run. */
  seq: number;
  kind: string;
  node?: string;
  data?: Record<string, unknown>;
}

export interface TraceResult {
  type: "result";
  status: "passed" | "failed" | "error";
  failure?: FailureInfo;
  simTimeMs: number;
  steps: number;
  hash: string;
}

export type TraceRecord = TraceHeader | TraceEvent | TraceResult;

export interface TraceFile {
  header: TraceHeader;
  events: TraceEvent[];
  result: TraceResult;
}

export class TraceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TraceError";
  }
}

export function encodeTraceRecord(record: TraceRecord): string {
  return JSON.stringify(record);
}

/** Parse a JSONL trace. Throws TraceError naming the offending line. */
export function parseTrace(text: string): TraceFile {
  const lines = text.split("\n");
  let header: TraceHeader | undefined;
  let result: TraceResult | undefined;
  const events: TraceEvent[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new TraceError(`line ${i + 1}: invalid JSON`);
    }
    if (typeof value !== "object" || value === null || !("type" in value)) {
      throw new TraceError(`line ${i + 1}: expected a trace record with a type`);
    }
    const record = value as TraceRecord;
    if (record.type === "header") {
      if (header) throw new TraceError(`line ${i + 1}: duplicate header`);
      if (record.version !== TRACE_VERSION) {
        throw new TraceError(`line ${i + 1}: unsupported trace version ${record.version}`);
      }
      header = record;
    } else if (record.type === "event") {
      if (!header) throw new TraceError(`line ${i + 1}: event before header`);
      if (result) throw new TraceError(`line ${i + 1}: event after result`);
      events.push(record);
    } else if (record.type === "result") {
      if (result) throw new TraceError(`line ${i + 1}: duplicate result`);
      result = record;
    } else {
      throw new TraceError(`line ${i + 1}: unknown record type ${JSON.stringify((record as { type: unknown }).type)}`);
    }
  }
  if (!header) throw new TraceError("missing header record");
  if (!result) throw new TraceError("missing result record");
  return { header, events, result };
}

/** A stable signature of a failure used by the shrinker's predicate. */
export function failureSignature(failure: FailureInfo | undefined): string {
  if (!failure) return "none";
  return failure.check ? `check:${failure.check}` : `${failure.kind}:${failure.message}`;
}
