import { MAX_TIME_LIMIT_MS } from "./version";

export interface DiskLatency {
  readMs: number;
  writeMs: number;
  fsyncMs: number;
}

export interface NetworkLatency {
  minMs: number;
  maxMs: number;
}

export interface FaultConfig {
  /** Probability applied at BUGGIFY points (0..1). */
  buggify: number;
  /** Probability of a crash roll per node per crash tick. */
  crash: number;
  crashEveryMs: number;
  restartDelayMs: number;
  networkDrop: number;
  networkDuplicate: number;
  networkExtraDelayMs: number;
  partition: number;
  partitionEveryMs: number;
  diskError: number;
  diskLatency: DiskLatency;
  networkLatency: NetworkLatency;
  /** Virtual milliseconds charged per synchronous I/O request (0 disables). */
  ioCostMs: number;
}

export interface ScenarioNode {
  /** Template id. `{{index}}` is replaced with the 0-based spawn index. */
  id: string;
  count: number;
  /** e.g. ["node", "server.js", "--id", "{{id}}"]. `{{id}}` is the expanded id. */
  command: string[];
  env: Record<string, string>;
  /** Whether the host restarts this node after a crash. */
  restart: boolean;
  /** Initial virtual files for every spawned instance, path -> UTF-8 content. */
  files: Record<string, string>;
}

export interface Scenario {
  name: string;
  description?: string;
  seed: number;
  maxTimeMs: number;
  maxSteps: number;
  /** Real working directory of the app processes. Defaults to process.cwd(). */
  cwd?: string;
  nodes: ScenarioNode[];
  faults: FaultConfig;
  /** Initial virtual files shared by all nodes (node files win). */
  files: Record<string, string>;
}

export type Fault =
  | { time: number; kind: "crash"; node: string }
  | { time: number; kind: "restart"; node: string }
  | { time: number; kind: "partition"; a: string; b: string; partitioned: boolean }
  | { time: number; kind: "net-drop"; messageId: number; from: string; to: string }
  | { time: number; kind: "net-duplicate"; messageId: number; from: string; to: string }
  | { time: number; kind: "net-delay"; messageId: number; from: string; to: string; extraMs: number }
  | { time: number; kind: "disk-error"; node: string; op: string }
  | { time: number; kind: "buggify"; node: string; tag: string; value: boolean };

export const DEFAULT_FAULTS: FaultConfig = {
  buggify: 0.25,
  crash: 0.1,
  crashEveryMs: 1000,
  restartDelayMs: 250,
  networkDrop: 0.02,
  networkDuplicate: 0.01,
  networkExtraDelayMs: 0,
  partition: 0.02,
  partitionEveryMs: 2000,
  diskError: 0.0,
  diskLatency: { readMs: 1, writeMs: 2, fsyncMs: 5 },
  networkLatency: { minMs: 1, maxMs: 10 },
  ioCostMs: 0,
};

const SCENARIO_KEYS = new Set([
  "name",
  "description",
  "seed",
  "maxTimeMs",
  "maxSteps",
  "cwd",
  "nodes",
  "faults",
  "files",
]);
const NODE_KEYS = new Set(["id", "count", "command", "env", "restart", "files"]);
const FAULT_KEYS = new Set(Object.keys(DEFAULT_FAULTS));

export class ScenarioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScenarioError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKeys(value: Record<string, unknown>, allowed: Set<string>, where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new ScenarioError(`${where}: unknown field "${key}" (allowed: ${[...allowed].join(", ")})`);
    }
  }
}

function numberField(value: unknown, fallback: number, where: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new ScenarioError(`${where}: expected a number between ${min} and ${max}, got ${JSON.stringify(value)}`);
  }
  return value;
}

function stringRecord(value: unknown, where: string): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new ScenarioError(`${where}: expected an object of string values`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "string") throw new ScenarioError(`${where}.${k}: expected a string`);
    out[k] = v;
  }
  return out;
}

function parseNode(value: unknown, index: number): ScenarioNode {
  const where = `nodes[${index}]`;
  if (!isRecord(value)) throw new ScenarioError(`${where}: expected an object`);
  unknownKeys(value, NODE_KEYS, where);
  if (typeof value.id !== "string" || value.id.trim() === "") {
    throw new ScenarioError(`${where}.id: expected a non-empty string`);
  }
  const count = Math.floor(numberField(value.count, 1, `${where}.count`, 1, 64));
  if (!Array.isArray(value.command) || value.command.length === 0 || value.command.some((c) => typeof c !== "string")) {
    throw new ScenarioError(`${where}.command: expected a non-empty array of strings`);
  }
  return {
    id: value.id,
    count,
    command: value.command as string[],
    env: stringRecord(value.env, `${where}.env`),
    restart: value.restart === undefined ? true : value.restart === true,
    files: stringRecord(value.files, `${where}.files`),
  };
}

function parseFaults(value: unknown): FaultConfig {
  if (value === undefined) return { ...DEFAULT_FAULTS, diskLatency: { ...DEFAULT_FAULTS.diskLatency }, networkLatency: { ...DEFAULT_FAULTS.networkLatency } };
  if (!isRecord(value)) throw new ScenarioError("faults: expected an object");
  unknownKeys(value, FAULT_KEYS, "faults");
  const latency = value.diskLatency;
  const netLatency = value.networkLatency;
  if (latency !== undefined && !isRecord(latency)) throw new ScenarioError("faults.diskLatency: expected an object");
  if (netLatency !== undefined && !isRecord(netLatency)) throw new ScenarioError("faults.networkLatency: expected an object");
  return {
    buggify: numberField(value.buggify, DEFAULT_FAULTS.buggify, "faults.buggify", 0, 1),
    crash: numberField(value.crash, DEFAULT_FAULTS.crash, "faults.crash", 0, 1),
    crashEveryMs: numberField(value.crashEveryMs, DEFAULT_FAULTS.crashEveryMs, "faults.crashEveryMs", 1),
    restartDelayMs: numberField(value.restartDelayMs, DEFAULT_FAULTS.restartDelayMs, "faults.restartDelayMs"),
    networkDrop: numberField(value.networkDrop, DEFAULT_FAULTS.networkDrop, "faults.networkDrop", 0, 1),
    networkDuplicate: numberField(value.networkDuplicate, DEFAULT_FAULTS.networkDuplicate, "faults.networkDuplicate", 0, 1),
    networkExtraDelayMs: numberField(value.networkExtraDelayMs, DEFAULT_FAULTS.networkExtraDelayMs, "faults.networkExtraDelayMs"),
    partition: numberField(value.partition, DEFAULT_FAULTS.partition, "faults.partition", 0, 1),
    partitionEveryMs: numberField(value.partitionEveryMs, DEFAULT_FAULTS.partitionEveryMs, "faults.partitionEveryMs", 1),
    diskError: numberField(value.diskError, DEFAULT_FAULTS.diskError, "faults.diskError", 0, 1),
    ioCostMs: numberField(value.ioCostMs, DEFAULT_FAULTS.ioCostMs, "faults.ioCostMs", 0),
    diskLatency: {
      readMs: numberField(latency?.readMs, DEFAULT_FAULTS.diskLatency.readMs, "faults.diskLatency.readMs"),
      writeMs: numberField(latency?.writeMs, DEFAULT_FAULTS.diskLatency.writeMs, "faults.diskLatency.writeMs"),
      fsyncMs: numberField(latency?.fsyncMs, DEFAULT_FAULTS.diskLatency.fsyncMs, "faults.diskLatency.fsyncMs"),
    },
    networkLatency: {
      minMs: numberField(netLatency?.minMs, DEFAULT_FAULTS.networkLatency.minMs, "faults.networkLatency.minMs"),
      maxMs: numberField(netLatency?.maxMs, DEFAULT_FAULTS.networkLatency.maxMs, "faults.networkLatency.maxMs"),
    },
  };
}

/** Parse and validate a scenario document, applying documented defaults. */
export function parseScenario(value: unknown): Scenario {
  if (!isRecord(value)) throw new ScenarioError("scenario: expected a JSON object");
  unknownKeys(value, SCENARIO_KEYS, "scenario");
  if (typeof value.name !== "string" || value.name.trim() === "") {
    throw new ScenarioError("scenario.name: expected a non-empty string");
  }
  if (!Array.isArray(value.nodes) || value.nodes.length === 0) {
    throw new ScenarioError("scenario.nodes: expected a non-empty array");
  }
  const maxTimeMs = numberField(value.maxTimeMs, 10_000, "scenario.maxTimeMs", 1, MAX_TIME_LIMIT_MS);
  const net = parseFaults(value.faults).networkLatency;
  if (net.maxMs < net.minMs) throw new ScenarioError("faults.networkLatency: maxMs must be >= minMs");
  return {
    name: value.name,
    description: typeof value.description === "string" ? value.description : undefined,
    seed: Math.floor(numberField(value.seed, 1, "scenario.seed", 0)),
    maxTimeMs,
    maxSteps: Math.floor(numberField(value.maxSteps, 1_000_000, "scenario.maxSteps", 1)),
    cwd: typeof value.cwd === "string" ? value.cwd : undefined,
    nodes: value.nodes.map(parseNode),
    faults: parseFaults(value.faults),
    files: stringRecord(value.files, "scenario.files"),
  };
}

/** Expand `count` into concrete node ids, replacing `{{index}}` and `{{id}}`. */
export function expandNodeIds(node: ScenarioNode): string[] {
  const ids: string[] = [];
  for (let i = 0; i < node.count; i++) {
    const template = node.id.includes("{{index}}") ? node.id : node.count > 1 ? `${node.id}-${i}` : node.id;
    ids.push(template.replace(/\{\{index\}\}/g, String(i)));
  }
  return ids;
}
