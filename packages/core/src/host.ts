import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import * as nodePath from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  PROTOCOL_VERSION,
  TRACE_VERSION,
  canonicalJson,
  expandNodeIds,
  sha256,
  type FailureInfo,
  type Fault,
  type FsCall,
  type FsStat,
  type HostResponse,
  type SdkRequest,
  type Scenario,
  type SimEvent,
  type TraceEvent,
  type TraceFile,
  type TraceHeader,
  type TraceResult,
} from "@arinbalyan/groundhog-protocol";
import { VirtualClock } from "./clock";
import { DiskError, VirtualDisk } from "./disk";
import { BinaryHeap } from "./heap";
import { NetworkError, SimNetwork } from "./network";
import { Prng, fnv1a } from "./prng";
import type { NetFaultDecision, OutboundEvent, SimEnv } from "./env";

export interface RunOptions {
  scenario: Scenario;
  /** Absolute path to the SDK preload entry (register.js). */
  sdkRegisterPath: string;
  seed?: number;
  /** Pinned fault schedule. When set, seeded fault rolls are suppressed. */
  faults?: Fault[];
  maxTimeMs?: number;
  tracePath?: string;
  quiet?: boolean;
  log?: (line: string) => void;
  wallClockTimeoutMs?: number;
}

export interface RunResult {
  status: "passed" | "failed" | "error";
  failure?: FailureInfo;
  simTimeMs: number;
  steps: number;
  hash: string;
  trace: TraceFile;
  tracePath?: string;
  firedFaults: Fault[];
}

interface ScheduledEvent {
  time: number;
  seq: number;
  action: () => void;
}

interface TimerState {
  delayMs: number;
  repeat: boolean;
  generation: number;
}

type NodeStatus = "starting" | "running" | "ready" | "blocked" | "exiting" | "exited" | "done";

interface NodeRuntime {
  id: string;
  index: number;
  spec: Scenario["nodes"][number];
  priority: number;
  disk: VirtualDisk;
  proc: ChildProcess | null;
  generation: number;
  status: NodeStatus;
  ctlBuffer: string;
  outBuffer: string;
  errBuffer: string;
  pendingRequest: SdkRequest | null;
  gateRequest: SdkRequest | null;
  eventQueue: SimEvent[];
  timers: Map<number, TimerState>;
  crashPending: boolean;
  restartPending: boolean;
  expectedExit: boolean;
  helloReceived: boolean;
  appRng: Prng;
  buggifyCounters: Map<string, number>;
  /** A child process whose stdin is a pipe instead of /dev/null. */
  stdin: boolean;
}

interface ChildRun {
  parent: NodeRuntime;
  requestId?: number;
  stdout: string;
  stderr: string;
  async?: boolean;
  handle?: number;
  ipc?: boolean;
}

const MAX_IO = 16 * 1024 * 1024;

export class Host implements SimEnv {
  private readonly scenario: Scenario;
  private readonly seed: number;
  private readonly maxTimeMs: number;
  private readonly cwd: string;
  private readonly pinned: Fault[] | null;
  private readonly clock = new VirtualClock();
  private readonly heap = new BinaryHeap<ScheduledEvent>((a, b) => (a.time !== b.time ? a.time - b.time : a.seq - b.seq));
  private readonly nodes = new Map<string, NodeRuntime>();
  private readonly childRuns = new Map<string, ChildRun>();
  private readonly childByHandle = new Map<string, string>();
  private childSeq = 0;
  private readonly network: SimNetwork;
  private readonly rootRng: Prng;
  private readonly schedRng: Prng;
  private readonly faultRng: Prng;
  private readonly buggifyRng: Prng;
  private readonly traceEvents: TraceEvent[] = [];
  private readonly firedFaults: Fault[] = [];
  private readonly partitions = new Set<string>();
  private readonly ipToNode = new Map<string, string>();
  private readonly nodeToIp = new Map<string, string>();
  private readonly pinnedByMessage = new Map<number, Fault[]>();
  private pinnedTimeFaults: Fault[] = [];
  private pinnedTimeIndex = 0;
  private nextCrashAt = 0;
  private nextPartitionAt = 0;
  private readonly pinnedByDisk = new Map<string, Fault[]>();
  private readonly ioCostMs: number;
  private readonly startReal = Date.now();
  private readonly options: RunOptions;
  private runningNode: NodeRuntime | null = null;
  private failure: FailureInfo | undefined;
  private steps = 0;
  private schedSeq = 0;
  private simSeq = 0;
  private traceSeq = 0;
  private nextEphemeralPort = 20000;
  private finishing = false;
  private finalized = false;
  private watchdog: NodeJS.Timeout | undefined;
  private finishTimer: NodeJS.Timeout | undefined;
  private resolveRun: ((result: RunResult) => void) | undefined;

  constructor(options: RunOptions) {
    this.options = options;
    this.scenario = options.scenario;
    this.seed = options.seed ?? options.scenario.seed;
    this.maxTimeMs = options.maxTimeMs ?? options.scenario.maxTimeMs;
    this.cwd = options.scenario.cwd ?? process.cwd();
    this.pinned = options.faults ? options.faults.map((f) => ({ ...f })) : null;
    this.ioCostMs = this.scenario.faults.ioCostMs;
    this.rootRng = new Prng(this.seed);
    this.schedRng = this.rootRng.fork("sched");
    this.faultRng = this.rootRng.fork("faults");
    this.buggifyRng = this.rootRng.fork("buggify");
    this.network = new SimNetwork(this, this.rootRng.fork("net"), this.scenario.faults.networkLatency);
    this.buildNodes();
    this.indexPinnedFaults();
    this.watchdog = setTimeout(() => {
      if (this.finalized) return;
      if (!this.failure) {
        this.failure = { kind: "timeout", message: "wall-clock watchdog exceeded" };
      }
      this.beginFinish("watchdog");
    }, options.wallClockTimeoutMs ?? 120_000);
  }

  async run(): Promise<RunResult> {
    this.trace("run.start", undefined, {
      scenario: this.scenario.name,
      seed: this.seed,
      nodes: [...this.nodes.keys()],
      maxTimeMs: this.maxTimeMs,
    });
    if (this.ioCostMs > 0) {
      // Time only moves at I/O boundaries, so drive time-based faults from
      // there instead of from heap events that would fire after the app ends.
      if (this.pinned) {
        this.pinnedTimeFaults = this.pinned
          .filter((fault) => fault.kind === "crash" || fault.kind === "partition")
          .map((fault, index) => ({ fault, index }))
          .sort((a, b) => a.fault.time - b.fault.time || a.index - b.index)
          .map((entry) => entry.fault);
      } else {
        this.nextCrashAt = this.scenario.faults.crashEveryMs;
        this.nextPartitionAt = this.scenario.faults.partitionEveryMs;
        this.scheduleCrashTick();
        this.schedulePartitionTick();
      }
    } else if (this.pinned) {
      for (const fault of this.pinned) {
        if (fault.kind === "crash" || fault.kind === "partition") {
          this.schedule(Math.max(0, fault.time), () => {
            if (!this.finishing) this.applyScheduledFault(fault);
          });
        }
      }
    } else {
      this.scheduleCrashTick();
      this.schedulePartitionTick();
    }
    this.schedule(this.maxTimeMs, () => {
      if (!this.finishing) this.beginFinish("time budget");
    });
    for (const node of this.nodes.values()) this.spawnProcess(node);
    this.pump();
    return new Promise<RunResult>((resolve) => {
      this.resolveRun = resolve;
    });
  }

  // ---------------------------------------------------------------- SimEnv

  now(): number {
    return this.clock.now();
  }

  schedule(delayMs: number, action: () => void): void {
    this.heap.push({ time: this.clock.now() + Math.max(0, delayMs), seq: this.schedSeq++, action });
  }

  trace(kind: string, node?: string, data?: Record<string, unknown>): void {
    this.traceEvents.push({
      type: "event",
      t: this.clock.now(),
      seq: this.traceSeq++,
      kind,
      ...(node === undefined ? {} : { node }),
      ...(data === undefined ? {} : { data }),
    });
  }

  deliver(nodeId: string, outbound: OutboundEvent): void {
    const node = this.nodes.get(nodeId);
    if (!node || !node.proc || node.status === "exited" || node.status === "done") return;
    const event = { ...outbound, seq: this.simSeq++, time: this.clock.now() } as SimEvent;
    node.eventQueue.push(event);
    const stream = stdioOf(node.proc, 5) as Writable | null;
    if (stream && stream.writable) stream.write(`${JSON.stringify(event)}\n`);
  }

  netFault(messageId: number, from: string, to: string): NetFaultDecision {
    const decision: NetFaultDecision = { drop: false, duplicate: false, extraDelayMs: 0 };
    if (this.pinned) {
      for (const fault of this.pinnedByMessage.get(messageId) ?? []) {
        if (fault.kind === "net-drop") decision.drop = true;
        else if (fault.kind === "net-duplicate") decision.duplicate = true;
        else if (fault.kind === "net-delay") decision.extraDelayMs += fault.extraMs;
        this.recordFault(fault);
      }
      return decision;
    }
    const cfg = this.scenario.faults;
    if (cfg.networkDrop > 0 && this.faultRng.bool(cfg.networkDrop)) {
      decision.drop = true;
      this.recordFault({ time: this.now(), kind: "net-drop", messageId, from, to });
    }
    if (cfg.networkDuplicate > 0 && this.faultRng.bool(cfg.networkDuplicate)) {
      decision.duplicate = true;
      this.recordFault({ time: this.now(), kind: "net-duplicate", messageId, from, to });
    }
    if (cfg.networkExtraDelayMs > 0 && this.faultRng.bool(0.25)) {
      decision.extraDelayMs = this.faultRng.int(cfg.networkExtraDelayMs + 1);
      if (decision.extraDelayMs > 0) {
        this.recordFault({ time: this.now(), kind: "net-delay", messageId, from, to, extraMs: decision.extraDelayMs });
      }
    }
    return decision;
  }

  isPartitioned(a: string, b: string): boolean {
    return this.partitions.has(partitionKey(a, b));
  }

  resolveHost(host: string): string | undefined {
    if (this.nodes.has(host)) return host;
    return this.ipToNode.get(host);
  }

  // Loopback names always mean "the node making the call". In a multi-node
  // simulation there is no shared host, so 127.0.0.1 must not reach another
  // node's server.
  private resolveHostFor(nodeId: string, host: string): string | undefined {
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0") return nodeId;
    return this.resolveHost(host);
  }

  // ------------------------------------------------------------- setup

  private buildNodes(): void {
    const files = { ...this.scenario.files };
    for (const spec of this.scenario.nodes) {
      const ids = expandNodeIds(spec);
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        if (this.nodes.has(id)) throw new Error(`duplicate node id ${id}`);
        const nodeFiles: Record<string, string> = { ...files, ...spec.files };
        const resolved: Record<string, string> = {};
        for (const [file, content] of Object.entries(nodeFiles)) {
          resolved[nodePath.isAbsolute(file) ? file : nodePath.resolve(this.cwd, file)] = content;
        }
        const index = this.nodes.size;
        const ip = `10.0.0.${index + 1}`;
        this.nodeToIp.set(id, ip);
        this.ipToNode.set(ip, id);
        this.nodes.set(id, {
          id,
          index,
          spec,
          priority: 0,
          disk: new VirtualDisk(resolved, this.cwd),
          proc: null,
          generation: 0,
          status: "starting",
          ctlBuffer: "",
          outBuffer: "",
          errBuffer: "",
          pendingRequest: null,
          gateRequest: null,
          eventQueue: [],
          timers: new Map(),
          crashPending: false,
          restartPending: false,
          expectedExit: false,
          helloReceived: false,
          appRng: this.rootRng.fork(`app:${id}`),
          buggifyCounters: new Map(),
          stdin: false,
        });
      }
    }
    const ids = [...this.nodes.keys()];
    const priority = this.rootRng.fork("priority").shuffle([...ids]);
    priority.forEach((id, rank) => {
      const node = this.nodes.get(id);
      if (node) node.priority = rank;
    });
  }

  private indexPinnedFaults(): void {
    if (!this.pinned) return;
    for (const fault of this.pinned) {
      if (fault.kind === "net-drop" || fault.kind === "net-duplicate" || fault.kind === "net-delay") {
        const list = this.pinnedByMessage.get(fault.messageId) ?? [];
        list.push(fault);
        this.pinnedByMessage.set(fault.messageId, list);
      } else if (fault.kind === "disk-error") {
        const key = `${fault.node}|${fault.op}`;
        const list = this.pinnedByDisk.get(key) ?? [];
        list.push(fault);
        this.pinnedByDisk.set(key, list);
      }
    }
  }

  private spawnProcess(node: NodeRuntime, cwd = this.cwd): void {
    const generation = ++node.generation;
    const command = node.spec.command.map((arg) =>
      arg.replace(/\{\{id\}\}/g, node.id).replace(/\{\{index\}\}/g, String(node.index)),
    );
    let file = command[0];
    let args = command.slice(1);
    if (file === "node" || file === "nodejs" || file === process.execPath) {
      file = process.execPath;
      args = ["--require", this.options.sdkRegisterPath, ...args];
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GROUNDHOG_CTL_IN: "3",
      GROUNDHOG_CTL_OUT: "4",
      GROUNDHOG_EVT: "5",
      GROUNDHOG_NODE_ID: node.id,
      GROUNDHOG_SEED: String(this.seed),
      GROUNDHOG_APP_ROOT: this.cwd,
      ...node.spec.env,
    };
    const proc = spawn(file, args, {
      cwd,
      env,
      stdio: [node.stdin ? "pipe" : "ignore", "pipe", "pipe", "pipe", "pipe", "pipe"],
    });
    node.proc = proc;
    node.status = "starting";
    node.restartPending = false;
    node.ctlBuffer = "";
    node.crashPending = false;
    node.expectedExit = false;
    node.helloReceived = false;
    node.eventQueue.push({ seq: this.simSeq++, time: this.clock.now(), type: "start" });
    for (const fd of [1, 2, 3, 4, 5]) {
      const stream = stdioOf(proc, fd);
      // Pipes report EPIPE/ECONNRESET when the run ends and either side closes.
      if (stream) stream.on("error", () => undefined);
    }
    // Data from a previous generation can still be buffered in its pipe; it
    // must never be answered on the restarted process's control channel.
    const ctlOut = stdioOf(proc, 4) as Readable | null;
    if (ctlOut) {
      ctlOut.on("data", (chunk: Buffer) => {
        if (node.generation === generation) this.onCtlData(node, chunk);
      });
    }
    const stdout = stdioOf(proc, 1) as Readable | null;
    if (stdout) {
      stdout.on("data", (chunk: Buffer) => {
        if (node.generation === generation) this.onOutput(node, chunk, false);
      });
    }
    const stderr = stdioOf(proc, 2) as Readable | null;
    if (stderr) {
      stderr.on("data", (chunk: Buffer) => {
        if (node.generation === generation) this.onOutput(node, chunk, true);
      });
    }
    proc.on("exit", (code, signal) => {
      if (process.env.GROUNDHOG_DEBUG) console.error("PROC EXIT", node.id, code, signal);
    });
    proc.on("close", (code, signal) => {
      if (process.env.GROUNDHOG_DEBUG) console.error("PROC CLOSE", node.id, code, signal);
      this.onExit(node, generation, code, signal);
    });
    proc.on("error", (error) => {
      this.recordFailure({ kind: "internal", message: `spawn failed for ${node.id}: ${error.message}`, node: node.id });
    });
    this.trace("node.spawn", node.id, { command: node.spec.command[0] });
  }

  // ------------------------------------------------------------- I/O

  private onCtlData(node: NodeRuntime, chunk: Buffer): void {
    node.ctlBuffer += chunk.toString("utf8");
    for (;;) {
      const index = node.ctlBuffer.indexOf("\n");
      if (index < 0) break;
      const line = node.ctlBuffer.slice(0, index);
      node.ctlBuffer = node.ctlBuffer.slice(index + 1);
      if (line.trim() === "") continue;
      let request: SdkRequest;
      try {
        request = JSON.parse(line) as SdkRequest;
      } catch {
        this.recordFailure({ kind: "internal", message: `malformed SDK request: ${line.slice(0, 200)}`, node: node.id });
        continue;
      }
      this.onRequest(node, request);
    }
  }

  private onOutput(node: NodeRuntime, chunk: Buffer, isError: boolean): void {
    const run = this.childRuns.get(node.id);
    if (run) {
      if (isError) run.stderr += chunk.toString("utf8");
      else run.stdout += chunk.toString("utf8");
      return;
    }
    const key = isError ? "errBuffer" : "outBuffer";
    node[key] += chunk.toString("utf8");
    for (;;) {
      const index = node[key].indexOf("\n");
      if (index < 0) break;
      const line = node[key].slice(0, index);
      node[key] = node[key].slice(index + 1);
      this.trace("log", node.id, { level: isError ? "stderr" : "stdout", message: line });
      if (!this.options.quiet) this.options.log?.(`[${node.id}] ${line}`);
    }
  }

  private onRequest(node: NodeRuntime, request: SdkRequest): void {
    const generation = node.generation;
    if (request.op === "hello") {
      node.helloReceived = true;
      this.respondResult(node, request.id, {
        nodeId: node.id,
        seed: this.seed,
        appRoot: this.cwd,
        protocol: PROTOCOL_VERSION,
      });
      this.pump();
      return;
    }
    if (this.finishing) {
      this.respond(node, { id: request.id, kind: "crash", reason: "run is finishing", time: this.now() });
      return;
    }
    if (request.op === "gate") {
      node.gateRequest = request;
      node.status = "ready";
      if (this.runningNode === node) this.runningNode = null;
      this.pump();
      return;
    }
    if (this.runningNode !== node) {
      this.respondError(node, request.id, "EPROTO", `request ${request.op} from a node that is not running`);
      return;
    }
    // Charge virtual time for I/O so time-based faults can reach apps that
    // never wait (a synchronous fs loop would otherwise finish in 0 ms).
    if (request.op === "fs" || request.op === "dns.lookup" || request.op.startsWith("net.")) {
      this.chargeIoCost();
      // A crash can synchronously pump a restart into place, so compare the
      // generation too: this request belongs to the process that is gone.
      if (node.crashPending || this.finishing || node.generation !== generation) return;
    }
    switch (request.op) {
      case "random": {
        const count = clampCount(request.count);
        this.respondResult(node, request.id, Array.from({ length: count }, () => node.appRng.nextFloat()));
        return;
      }
      case "randomBytes": {
        const count = clampCount(request.count);
        this.respondResult(node, request.id, node.appRng.bytes(count).toString("base64"));
        return;
      }
      case "timer.set": {
        const previous = node.timers.get(request.timerId);
        const generation = (previous?.generation ?? 0) + 1;
        node.timers.set(request.timerId, { delayMs: request.delayMs, repeat: request.repeat, generation });
        this.schedule(request.delayMs, () => this.fireTimer(node, request.timerId, generation));
        this.respondResult(node, request.id, {});
        return;
      }
      case "timer.clear": {
        node.timers.delete(request.timerId);
        this.respondResult(node, request.id, {});
        return;
      }
      case "net.listen": {
        const port = request.port === 0 ? this.nextEphemeralPort++ : request.port;
        try {
          this.network.listen(node.id, request.handle, port);
          this.respondResult(node, request.id, { port });
        } catch (error) {
          this.respondThrown(node, request.id, error);
        }
        return;
      }
      case "net.connect": {
        try {
          const target = this.resolveHostFor(node.id, request.host);
          if (!target) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${request.host}`), { code: "ENOTFOUND" });
          const connId = this.network.connect(node.id, request.handle, target, request.port);
          this.respondResult(node, request.id, { connId });
        } catch (error) {
          this.respondThrown(node, request.id, error);
        }
        return;
      }
      case "net.write": {
        try {
          const bytes = this.network.write(request.connId, request.side, request.data);
          this.respondResult(node, request.id, { bytes });
        } catch (error) {
          this.respondThrown(node, request.id, error);
        }
        return;
      }
      case "net.end":
        this.network.end(request.connId, request.side);
        this.respondResult(node, request.id, {});
        return;
      case "net.destroy":
        this.network.destroy(request.connId, request.side);
        this.respondResult(node, request.id, {});
        return;
      case "net.closeServer":
        this.network.closeServer(node.id, request.handle);
        this.respondResult(node, request.id, {});
        return;
      case "dns.lookup": {
        const target = this.resolveHostFor(node.id, request.hostname);
        if (target) {
          // Loopback keeps its conventional address; net.connect maps it back
          // to the calling node.
          const loopback = request.hostname === "127.0.0.1" || request.hostname === "::1" || request.hostname === "localhost" || request.hostname === "0.0.0.0";
          this.respondResult(node, request.id, {
            address: loopback ? request.hostname === "::1" ? "::1" : "127.0.0.1" : this.nodeToIp.get(target),
            family: request.hostname === "::1" ? 6 : 4,
          });
        } else {
          this.respondError(node, request.id, "ENOTFOUND", `getaddrinfo ENOTFOUND ${request.hostname}`);
        }
        return;
      }
      case "child.run":
        this.handleChildRun(node, request);
        return;
      case "child.spawn":
        this.handleChildSpawn(node, request);
        return;
      case "child.write":
      case "child.end": {
        const childId = this.childByHandle.get(`${node.id}:${request.handle}`);
        const child = childId ? this.nodes.get(childId) : undefined;
        if (!child) {
          this.respondError(node, request.id, "ESRCH", `no child process for handle ${request.handle}`);
          return;
        }
        if (request.op === "child.write") this.deliver(child.id, { type: "child.stdin", handle: request.handle, data: request.data });
        if (request.op === "child.end") this.deliver(child.id, { type: "child.stdinEnd", handle: request.handle });
        this.respondResult(node, request.id, {});
        return;
      }
      case "child.send": {
        // IPC is bidirectional: a child sends to its parent, a parent to its child.
        const run = this.childRuns.get(node.id);
        if (run && run.async && run.handle !== undefined) {
          this.deliver(run.parent.id, { type: "child.message", handle: run.handle, message: request.message });
          this.respondResult(node, request.id, {});
          return;
        }
        const childId = this.childByHandle.get(`${node.id}:${request.handle}`);
        const child = childId ? this.nodes.get(childId) : undefined;
        if (!child) {
          this.respondError(node, request.id, "ESRCH", `no child process for handle ${request.handle}`);
          return;
        }
        this.deliver(child.id, { type: "child.message", handle: request.handle, message: request.message });
        this.respondResult(node, request.id, {});
        return;
      }
      case "child.kill": {
        const childId = this.childByHandle.get(`${node.id}:${request.handle}`);
        const child = childId ? this.nodes.get(childId) : undefined;
        if (!child || !child.proc) {
          this.respondError(node, request.id, "ESRCH", `no child process for handle ${request.handle}`);
          return;
        }
        // Keep virtual time from racing ahead while the OS process dies:
        // the exit is a real-time event, so the node must stay unsettled.
        child.status = "exiting";
        child.gateRequest = null;
        child.pendingRequest = null;
        if (this.runningNode === child) this.runningNode = null;
        child.proc.kill(request.signal as NodeJS.Signals);
        this.respondResult(node, request.id, {});
        return;
      }
      case "child.stdout":
      case "child.stderr": {
        const run = this.childRuns.get(node.id);
        if (!run || !run.async || run.handle === undefined) {
          this.respondResult(node, request.id, {});
          return;
        }
        this.deliver(run.parent.id, {
          type: request.op === "child.stdout" ? "child.stdout" : "child.stderr",
          handle: run.handle,
          data: request.data,
        });
        this.respondResult(node, request.id, {});
        return;
      }
      case "udp.bind": {
        const port = request.port === 0 ? this.nextEphemeralPort++ : request.port;
        try {
          this.network.udpBind(node.id, request.handle, port);
          this.respondResult(node, request.id, { port });
        } catch (error) {
          this.respondThrown(node, request.id, error);
        }
        return;
      }
      case "udp.send": {
        try {
          const bytes = this.network.udpSend(node.id, request.handle, request.host, request.port, request.data);
          this.respondResult(node, request.id, { bytes });
        } catch (error) {
          this.respondThrown(node, request.id, error);
        }
        return;
      }
      case "udp.close": {
        this.network.udpClose(node.id, request.handle);
        this.respondResult(node, request.id, {});
        return;
      }
      case "fs":
        this.handleFs(node, request);
        return;
      case "log": {
        const run = this.childRuns.get(node.id);
        if (run) {
          this.trace("child.log", node.id, { level: request.level, message: request.message });
          if (run.async && run.handle !== undefined) {
            const isError = request.level === "error" || request.level === "warn";
            this.deliver(run.parent.id, {
              type: isError ? "child.stderr" : "child.stdout",
              handle: run.handle,
              data: Buffer.from(`${request.message}\n`).toString("base64"),
            });
          } else if (request.level === "error" || request.level === "warn") run.stderr += `${request.message}\n`;
          else run.stdout += `${request.message}\n`;
        } else {
          this.trace("app.log", node.id, { level: request.level, message: request.message });
          if (!this.options.quiet) this.options.log?.(`[${node.id}] ${request.message}`);
        }
        this.respondResult(node, request.id, {});
        return;
      }
      case "check": {
        this.trace("check", node.id, { name: request.name, ok: request.ok, details: request.details });
        if (!request.ok) {
          this.recordFailure({
            kind: "check",
            message: `check failed: ${request.name}`,
            node: node.id,
            check: request.name,
            time: this.now(),
            details: request.details,
          });
        }
        this.respondResult(node, request.id, {});
        return;
      }
      case "buggify": {
        const probability = request.probability ?? this.scenario.faults.buggify;
        const value = this.buggify(node, request.tag, probability);
        this.respondResult(node, request.id, value);
        return;
      }
      case "done": {
        this.trace("node.done", node.id, { code: request.code });
        if (this.childRuns.has(node.id)) {
          // Keep the node live until the OS process actually exits: its exit
          // is a host event, so virtual time must not advance past it.
          this.runningNode = null;
          node.status = "blocked";
          this.respondResult(node, request.id, {});
          return;
        }
        node.status = "done";
        this.runningNode = null;
        this.respondResult(node, request.id, {});
        if (request.code !== 0 && !this.failure) {
          this.recordFailure({ kind: "exit", message: `app reported exit code ${request.code}`, node: node.id });
        }
        this.pump();
        return;
      }
      default:
        this.respondError(node, (request as { id: number }).id, "ENOSYS", `unsupported operation ${(request as { op: string }).op}`);
    }
  }

  private fireTimer(node: NodeRuntime, timerId: number, generation: number): void {
    if (this.finishing) return;
    const timer = node.timers.get(timerId);
    if (!timer || timer.generation !== generation) return;
    this.deliver(node.id, { type: "timer", timerId });
    if (timer.repeat) {
      timer.generation++;
      this.schedule(timer.delayMs, () => this.fireTimer(node, timerId, timer.generation));
    }
  }

  // ------------------------------------------------------------- filesystem

  private handleChildSpawn(parent: NodeRuntime, request: Extract<SdkRequest, { op: "child.spawn" }>): void {
    const executable = request.command[0];
    if (executable !== "node" && executable !== "nodejs" && executable !== process.execPath) {
      this.respondError(
        parent,
        request.id,
        "GROUNDHOG_UNSUPPORTED",
        `child_process cannot run ${executable}: only Node commands are simulated`,
      );
      return;
    }
    const id = `${parent.id}:child:${++this.childSeq}`;
    const index = this.nodes.size;
    const ip = `10.1.${Math.floor(index / 250)}.${(index % 250) + 1}`;
    this.nodeToIp.set(id, ip);
    this.ipToNode.set(ip, id);
    const spec: Scenario["nodes"][number] = {
      id,
      count: 1,
      command: request.command,
      env: {
        ...(request.env ?? {}),
        GROUNDHOG_CHILD_HANDLE: String(request.handle),
        ...(request.ipc ? { GROUNDHOG_CHILD_IPC: "1" } : {}),
      },
      restart: false,
      files: {},
    };
    const child: NodeRuntime = {
      id,
      index,
      spec,
      priority: index,
      disk: parent.disk,
      proc: null,
      generation: 0,
      status: "starting",
      ctlBuffer: "",
      outBuffer: "",
      errBuffer: "",
      pendingRequest: null,
      gateRequest: null,
      eventQueue: [],
      timers: new Map(),
      crashPending: false,
      restartPending: false,
      expectedExit: false,
      helloReceived: false,
      appRng: this.rootRng.fork(`app:${id}`),
      buggifyCounters: new Map(),
      stdin: false,
    };
    this.nodes.set(id, child);
    this.childRuns.set(id, { parent, stdout: "", stderr: "", async: true, handle: request.handle, ipc: request.ipc });
    this.childByHandle.set(`${parent.id}:${request.handle}`, id);
    this.spawnProcess(child, request.cwd ? nodePath.resolve(this.cwd, request.cwd) : this.cwd);
    this.respondResult(parent, request.id, { pid: 10000 + this.childSeq, handle: request.handle, nodeId: id });
  }

  private handleChildRun(parent: NodeRuntime, request: Extract<SdkRequest, { op: "child.run" }>): void {
    const executable = request.command[0];
    if (executable !== "node" && executable !== "nodejs" && executable !== process.execPath) {
      this.respondError(
        parent,
        request.id,
        "GROUNDHOG_UNSUPPORTED",
        `child_process cannot run ${executable}: only Node commands are simulated`,
      );
      return;
    }
    const id = `${parent.id}:child:${++this.childSeq}`;
    const index = this.nodes.size;
    const ip = `10.1.${Math.floor(index / 250)}.${(index % 250) + 1}`;
    this.nodeToIp.set(id, ip);
    this.ipToNode.set(ip, id);
    const spec: Scenario["nodes"][number] = {
      id,
      count: 1,
      command: request.command,
      env: request.env ?? {},
      restart: false,
      files: {},
    };
    const child: NodeRuntime = {
      id,
      index,
      spec,
      priority: index,
      disk: parent.disk,
      proc: null,
      generation: 0,
      status: "starting",
      ctlBuffer: "",
      outBuffer: "",
      errBuffer: "",
      pendingRequest: null,
      gateRequest: null,
      eventQueue: [],
      timers: new Map(),
      crashPending: false,
      restartPending: false,
      expectedExit: false,
      helloReceived: false,
      appRng: this.rootRng.fork(`app:${id}`),
      buggifyCounters: new Map(),
      stdin: request.input !== undefined,
    };
    this.nodes.set(id, child);
    this.childRuns.set(id, { parent, requestId: request.id, stdout: "", stderr: "" });
    parent.pendingRequest = request;
    parent.status = "blocked";
    this.runningNode = null;
    this.spawnProcess(child, request.cwd ? nodePath.resolve(this.cwd, request.cwd) : this.cwd);
    const stdin = child.proc ? (stdioOf(child.proc, 0) as Writable | null) : null;
    stdin?.end(request.input ?? "");
    this.pump();
  }

  private handleFs(node: NodeRuntime, request: Extract<SdkRequest, { op: "fs" }>): void {
    const latency = request.sync ? 0 : this.fsLatency(request.call);
    if (latency === 0) {
      this.respondFs(node, request);
      return;
    }
    node.pendingRequest = request;
    node.status = "blocked";
    this.runningNode = null;
    this.schedule(latency, () => {
      if (this.finishing || node.pendingRequest !== request) return;
      node.pendingRequest = null;
      node.status = "running";
      this.runningNode = node;
      this.respondFs(node, request);
      this.pump();
    });
    this.pump();
  }

  private respondFs(node: NodeRuntime, request: Extract<SdkRequest, { op: "fs" }>): void {
    try {
      const result = this.executeFs(node, request.call);
      this.respondResult(node, request.id, result);
    } catch (error) {
      this.respondThrown(node, request.id, error);
    }
  }

  private fsLatency(call: FsCall): number {
    const latency = this.scenario.faults.diskLatency;
    switch (call.name) {
      case "fsync":
        return latency.fsyncMs;
      case "write":
      case "writeFile":
      case "appendFile":
      case "mkdir":
      case "rmdir":
      case "unlink":
      case "rename":
        return latency.writeMs;
      case "close":
      case "exists":
        return 0;
      default:
        return latency.readMs;
    }
  }

  private executeFs(node: NodeRuntime, call: FsCall): unknown {
    const now = this.now();
    switch (call.name) {
      case "open": {
        const fd = node.disk.open(call.path, call.flags, now);
        this.trace("disk.open", node.id, { path: node.disk.displayPath(call.path), flags: call.flags });
        return fd;
      }
      case "read": {
        this.maybeDiskError(node, "read", call.fd);
        const data = node.disk.read(call.fd, call.length, call.position);
        this.trace("disk.read", node.id, { fd: call.fd, bytes: data.length });
        return data.toString("base64");
      }
      case "write": {
        this.maybeDiskError(node, "write", call.fd);
        const bytes = node.disk.write(call.fd, Buffer.from(call.data, "base64"), call.position, now);
        this.trace("disk.write", node.id, { fd: call.fd, bytes });
        return bytes;
      }
      case "fsync": {
        this.maybeDiskError(node, "fsync", call.fd);
        node.disk.fsync(call.fd);
        this.trace("disk.fsync", node.id, { fd: call.fd });
        return {};
      }
      case "close":
        node.disk.close(call.fd);
        return {};
      case "stat": {
        const stat = node.disk.stat(call.path, now);
        this.trace("disk.stat", node.id, { path: node.disk.displayPath(call.path) });
        return stat satisfies FsStat;
      }
      case "lstat": {
        const stat = node.disk.lstat(call.path, now);
        this.trace("disk.lstat", node.id, { path: node.disk.displayPath(call.path) });
        return stat satisfies FsStat;
      }
      case "symlink":
        node.disk.symlink(call.target, call.path);
        this.trace("disk.symlink", node.id, { target: call.target, path: node.disk.displayPath(call.path) });
        return {};
      case "readlink":
        return node.disk.readlink(call.path);
      case "realpath":
        return node.disk.realpath(call.path);
      case "truncate":
        this.maybeDiskError(node, "truncate", undefined);
        node.disk.truncate(call.path, call.length, now);
        this.trace("disk.truncate", node.id, { path: node.disk.displayPath(call.path), length: call.length });
        return {};
      case "ftruncate":
        this.maybeDiskError(node, "truncate", call.fd);
        node.disk.ftruncate(call.fd, call.length, now);
        this.trace("disk.truncate", node.id, { fd: call.fd, length: call.length });
        return {};
      case "fstat": {
        const path = node.disk.pathForFd(call.fd);
        if (!path) throw new DiskError("EBADF", `bad file descriptor ${call.fd}`);
        const stat = node.disk.stat(path, now);
        this.trace("disk.stat", node.id, { fd: call.fd, path: node.disk.displayPath(path) });
        return stat satisfies FsStat;
      }
      case "readdir": {
        const entries = node.disk.readdir(call.path);
        this.trace("disk.readdir", node.id, { path: node.disk.displayPath(call.path), entries: entries.length });
        return entries;
      }
      case "mkdir":
        node.disk.mkdir(call.path, call.recursive);
        return {};
      case "rmdir":
        node.disk.rmdir(call.path);
        return {};
      case "unlink":
        node.disk.unlink(call.path);
        return {};
      case "rename":
        node.disk.rename(call.from, call.to);
        return {};
      case "readFileFd": {
        const path = node.disk.pathForFd(call.fd);
        if (!path) throw new DiskError("EBADF", `bad file descriptor ${call.fd}`);
        const stat = node.disk.stat(path, now);
        const position = node.disk.positionForFd(call.fd);
        const data = node.disk.read(call.fd, Math.max(0, stat.size - position), null);
        this.trace("disk.read", node.id, { fd: call.fd, bytes: data.length });
        return data.toString("base64");
      }
      case "readFile": {
        this.maybeDiskError(node, "read", undefined);
        const data = node.disk.readFile(call.path);
        this.trace("disk.read", node.id, { path: node.disk.displayPath(call.path), bytes: data.length });
        return data.toString("base64");
      }
      case "writeFile": {
        this.maybeDiskError(node, "write", undefined);
        const data = Buffer.from(call.data, "base64");
        node.disk.writeFile(call.path, data, now);
        this.trace("disk.write", node.id, { path: node.disk.displayPath(call.path), bytes: data.length });
        return {};
      }
      case "appendFile": {
        this.maybeDiskError(node, "write", undefined);
        const data = Buffer.from(call.data, "base64");
        node.disk.appendFile(call.path, data, now);
        this.trace("disk.write", node.id, { path: node.disk.displayPath(call.path), bytes: data.length });
        return {};
      }
      case "exists":
        return node.disk.exists(call.path);
      default:
        throw new DiskError("ENOSYS", `unsupported fs call ${(call as { name: string }).name}`);
    }
  }

  private maybeDiskError(node: NodeRuntime, op: string, fd: number | undefined): void {
    if (!this.diskFault(node, op)) return;
    const path = fd === undefined ? undefined : node.disk.pathForFd(fd);
    this.trace("disk.error", node.id, { op, ...(path ? { path: node.disk.displayPath(path) } : {}) });
    throw new DiskError("EIO", `injected disk error during ${op}`);
  }

  private diskFault(node: NodeRuntime, op: string): boolean {
    if (this.pinned) {
      const queue = this.pinnedByDisk.get(`${node.id}|${op}`);
      const fault = queue?.shift();
      if (!fault) return false;
      this.recordFault(fault);
      return true;
    }
    if (this.scenario.faults.diskError > 0 && this.faultRng.bool(this.scenario.faults.diskError)) {
      this.recordFault({ time: this.now(), kind: "disk-error", node: node.id, op });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------- faults

  private buggify(node: NodeRuntime, tag: string, probability: number): boolean {
    // Counter-based and independent of the fault schedule, so replaying a
    // trace does not need to record these decisions.
    const index = node.buggifyCounters.get(tag) ?? 0;
    node.buggifyCounters.set(tag, index + 1);
    const value = new Prng(fnv1a(`${this.seed}:${node.id}:${tag}:${index}`)).nextFloat() < probability;
    this.trace("buggify", node.id, { tag, value });
    return value;
  }

  private recordFault(fault: Fault): void {
    this.firedFaults.push(fault);
    this.trace("fault", "node" in fault ? fault.node : undefined, { kind: fault.kind, fault });
  }

  private scheduleCrashTick(): void {
    this.schedule(this.scenario.faults.crashEveryMs, () => {
      if (this.finishing) return;
      this.maybeCrash();
      this.scheduleCrashTick();
    });
  }

  private maybeCrash(): void {
    const live = [...this.nodes.values()].filter((node) => this.isLive(node));
    if (live.length > 0 && this.faultRng.bool(this.scenario.faults.crash)) {
      const node = this.faultRng.pick(live);
      const fault: Fault = { time: this.now(), kind: "crash", node: node.id };
      this.recordFault(fault);
      this.crashNode(node, "injected crash");
    }
  }

  /** Advance virtual time for I/O and apply any time-based faults it passed. */
  private chargeIoCost(): void {
    if (this.ioCostMs <= 0) return;
    this.clock.advanceBy(this.ioCostMs);
    if (this.finishing) return;
    if (this.pinned) {
      while (this.pinnedTimeIndex < this.pinnedTimeFaults.length && this.pinnedTimeFaults[this.pinnedTimeIndex].time <= this.now()) {
        this.applyScheduledFault(this.pinnedTimeFaults[this.pinnedTimeIndex++]);
      }
      return;
    }
    while (this.now() >= this.nextCrashAt) {
      this.nextCrashAt += this.scenario.faults.crashEveryMs;
      this.maybeCrash();
    }
    while (this.now() >= this.nextPartitionAt) {
      this.nextPartitionAt += this.scenario.faults.partitionEveryMs;
      this.maybePartition();
    }
  }

  private schedulePartitionTick(): void {
    this.schedule(this.scenario.faults.partitionEveryMs, () => {
      if (this.finishing) return;
      this.maybePartition();
      this.schedulePartitionTick();
    });
  }

  private maybePartition(): void {
    const ids = [...this.nodes.values()].filter((n) => this.isLive(n)).map((n) => n.id);
    if (ids.length >= 2 && this.faultRng.bool(this.scenario.faults.partition)) {
      const a = this.faultRng.pick(ids);
      const b = this.faultRng.pick(ids.filter((id) => id !== a));
      const key = partitionKey(a, b);
      const partitioned = !this.partitions.has(key);
      if (partitioned) this.partitions.add(key);
      else this.partitions.delete(key);
      this.recordFault({ time: this.now(), kind: "partition", a, b, partitioned });
      this.trace("partition", a, { a, b, partitioned });
    }
  }

  private applyScheduledFault(fault: Fault): void {
    if (fault.kind === "crash") {
      const node = this.nodes.get(fault.node);
      if (!node || !this.isLive(node)) return;
      this.recordFault(fault);
      this.crashNode(node, "injected crash");
    } else if (fault.kind === "partition") {
      const key = partitionKey(fault.a, fault.b);
      if (fault.partitioned) this.partitions.add(key);
      else this.partitions.delete(key);
      this.recordFault(fault);
      this.trace("partition", fault.a, { a: fault.a, b: fault.b, partitioned: fault.partitioned });
    }
  }

  private crashNode(node: NodeRuntime, reason: string): void {
    if (!node.proc || !this.isLive(node)) return;
    node.disk.crash();
    node.expectedExit = true;
    node.crashPending = true;
    this.trace("node.crash", node.id, { reason });
    this.network.onNodeCrash(node.id);
    if (this.runningNode === node) this.runningNode = null;
    node.gateRequest = null;
    node.pendingRequest = null;
    node.eventQueue = [];
    node.timers.clear();
    node.status = "exited";
    node.proc.kill("SIGKILL");
    if (node.spec.restart && !this.finishing) {
      node.restartPending = true;
      this.schedule(this.scenario.faults.restartDelayMs, () => {
        if (this.finishing) return;
        this.trace("node.restart", node.id);
        this.spawnProcess(node);
        this.pump();
      });
    }
    this.pump();
  }

  // ------------------------------------------------------------- process lifecycle

  private onExit(node: NodeRuntime, generation: number, code: number | null, signal: NodeJS.Signals | null): void {
    if (generation !== node.generation) return;
    node.proc = null;
    const run = this.childRuns.get(node.id);
    if (run) {
      this.childRuns.delete(node.id);
      this.nodes.delete(node.id);
      this.nodeToIp.delete(node.id);
      for (const [ip, id] of this.ipToNode) if (id === node.id) this.ipToNode.delete(ip);
      this.trace("node.exit", node.id, { code, signal, expected: true });
      if (this.runningNode === node) this.runningNode = null;
      if (run.async && run.handle !== undefined) {
        this.childByHandle.delete(`${run.parent.id}:${run.handle}`);
        if (run.stdout) {
          this.deliver(run.parent.id, {
            type: "child.stdout",
            handle: run.handle,
            data: Buffer.from(run.stdout).toString("base64"),
          });
        }
        if (run.stderr) {
          this.deliver(run.parent.id, {
            type: "child.stderr",
            handle: run.handle,
            data: Buffer.from(run.stderr).toString("base64"),
          });
        }
        this.deliver(run.parent.id, { type: "child.exit", handle: run.handle, code, signal });
      } else {
        run.parent.pendingRequest = null;
        // The parent resumes inside the event that requested the child, so it is
        // the running process again until its next gate request.
        run.parent.status = "running";
        this.runningNode = run.parent;
        this.respondResult(run.parent, run.requestId!, { status: code, signal, stdout: run.stdout, stderr: run.stderr });
      }
      this.pump();
      return;
    }
    if (this.finishing) return;
    if (this.runningNode === node) this.runningNode = null;
    if (node.expectedExit || node.crashPending) {
      // The crash was already recorded at its scheduled virtual time; the OS
      // reporting the exit later is real-time noise, not simulation state.
      node.status = "exited";
      return;
    }
    this.trace("node.exit", node.id, { code, signal, expected: false });
    if (code === 0) {
      node.status = "done";
      if (this.allNodesDone()) this.beginFinish("all nodes done");
    } else {
      node.status = "exited";
      this.recordFailure({
        kind: "exit",
        message: `node exited with code ${code ?? "null"} signal ${signal ?? "none"}`,
        node: node.id,
      });
    }
    this.pump();
  }

  private isLive(node: NodeRuntime): boolean {
    return node.status !== "exited" && node.status !== "done";
  }

  private allNodesDone(): boolean {
    for (const node of this.nodes.values()) {
      if (node.status === "done") continue;
      if (node.status === "exited" && !node.restartPending) continue;
      return false;
    }
    return true;
  }

  // ------------------------------------------------------------- scheduler

  private pump(): void {
    for (;;) {
      if (this.finalized || this.finishing) return;
      if (this.runningNode) return;
      if (this.failure) {
        this.beginFinish("failure");
        return;
      }
      if (this.allNodesDone()) {
        this.beginFinish("all nodes done");
        return;
      }
      if (this.clock.now() >= this.maxTimeMs) {
        this.beginFinish("time budget");
        return;
      }
      // Quiescence barrier: only choose the next node once every live process
      // is blocked on the host (gate request, in-flight request, or startup).
      // Without it, the winner would depend on real process startup timing.
      const settled = [...this.nodes.values()]
        .filter((node) => this.isLive(node))
        .every((node) => node.gateRequest !== null || node.pendingRequest !== null);
      if (!settled) {
        if (process.env.GROUNDHOG_DEBUG) {
          console.error("UNSETTLED", [...this.nodes.values()].map((n) => `${n.id}:${n.status}:gate=${n.gateRequest !== null}:pending=${n.pendingRequest !== null}`).join(" "));
        }
        return;
      }
      const ready = [...this.nodes.values()]
        .filter((node) => node.gateRequest && node.eventQueue.length > 0)
        .sort((a, b) => a.priority - b.priority);
      if (ready.length > 0) {
        const node = ready[0];
        const request = node.gateRequest;
        const event = node.eventQueue.shift();
        if (!request || !event) continue;
        node.gateRequest = null;
        node.status = "running";
        this.runningNode = node;
        this.steps++;
        if (this.steps > this.scenario.maxSteps) {
          this.recordFailure({ kind: "timeout", message: `step budget ${this.scenario.maxSteps} exhausted` });
          continue;
        }
        this.trace("sched.grant", node.id, { event: event.type });
        this.respond(node, { id: request.id, kind: "grant", event, time: this.now() });
        return;
      }
      const next = this.heap.peek();
      if (next) {
        if (next.time > this.clock.now()) this.clock.advanceTo(next.time);
        const event = this.heap.pop();
        if (event) event.action();
        continue;
      }
      if (this.allNodesDone()) {
        this.beginFinish("all nodes done");
        return;
      }
      this.recordFailure({ kind: "deadlock", message: "no runnable node and no scheduled event" });
    }
  }

  private beginFinish(reason: string): void {
    if (this.finishing) return;
    this.finishing = true;
    this.trace("run.end", undefined, { reason, failure: this.failure?.kind ?? null });
    for (const node of this.nodes.values()) {
      if (node.proc) node.proc.kill("SIGKILL");
    }
    // Keep the event loop alive: finalize writes the trace and resolves the run.
    this.finishTimer = setTimeout(() => this.finalize(), 25);
  }

  private finalize(): void {
    if (this.finalized) return;
    this.finalized = true;
    if (this.watchdog) clearTimeout(this.watchdog);
    if (this.finishTimer) clearTimeout(this.finishTimer);
    const status: RunResult["status"] = this.failure
      ? this.failure.kind === "internal"
        ? "error"
        : "failed"
      : "passed";
    const hash = sha256(
      canonicalJson({
        scenario: { ...this.scenario, cwd: undefined },
        seed: this.seed,
        faults: this.firedFaults,
        maxTimeMs: this.maxTimeMs,
        events: this.traceEvents,
        status,
        failure: this.failure,
      }),
    );
    const result: TraceResult = {
      type: "result",
      status,
      ...(this.failure ? { failure: this.failure } : {}),
      simTimeMs: this.clock.now(),
      steps: this.steps,
      hash,
    };
    const header: TraceHeader = {
      type: "header",
      version: TRACE_VERSION,
      scenario: this.scenario,
      seed: this.seed,
      faults: this.firedFaults,
      maxTimeMs: this.maxTimeMs,
    };
    const trace: TraceFile = { header, events: this.traceEvents, result };
    if (this.options.tracePath) {
      mkdirSync(nodePath.dirname(this.options.tracePath), { recursive: true });
      const lines = [header, ...this.traceEvents, result].map((record) => JSON.stringify(record));
      writeFileSync(this.options.tracePath, `${lines.join("\n")}\n`, "utf8");
    }
    this.resolveRun?.({
      status,
      failure: this.failure,
      simTimeMs: this.clock.now(),
      steps: this.steps,
      hash,
      trace,
      tracePath: this.options.tracePath,
      firedFaults: this.firedFaults,
    });
  }

  // ------------------------------------------------------------- helpers

  private recordFailure(failure: FailureInfo): void {
    if (this.failure) return;
    this.failure = failure;
    this.trace("invariant.failed", failure.node, {
      kind: failure.kind,
      message: failure.message,
      check: failure.check,
    });
  }

  private respondResult(node: NodeRuntime, id: number, result: unknown): void {
    this.respond(node, { id, kind: "result", result: result ?? null, time: this.now() });
  }

  private respondError(node: NodeRuntime, id: number, code: string, message: string): void {
    this.respond(node, { id, kind: "error", error: { code, message }, time: this.now() });
  }

  private respondThrown(node: NodeRuntime, id: number, error: unknown): void {
    if (error instanceof DiskError || error instanceof NetworkError) {
      this.respondError(node, id, error.code, error.message);
    } else {
      const message = error instanceof Error ? error.message : String(error);
      this.respondError(node, id, "EIO", message);
    }
  }

  private respond(node: NodeRuntime, response: HostResponse): void {
    const proc = node.proc;
    if (!proc) return;
    const stream = stdioOf(proc, 3) as Writable | null;
    if (!stream || !stream.writable) return;
    stream.write(`${JSON.stringify(response)}\n`);
  }
}

function stdioOf(proc: ChildProcess, fd: number): Writable | Readable | null {
  return (proc.stdio as Array<Writable | Readable | null>)[fd] ?? null;
}

function partitionKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function clampCount(count: number): number {
  if (!Number.isFinite(count)) return 1;
  return Math.max(1, Math.min(MAX_IO, Math.floor(count)));
}

export async function runScenario(options: RunOptions): Promise<RunResult> {
  const host = new Host(options);
  return host.run();
}
