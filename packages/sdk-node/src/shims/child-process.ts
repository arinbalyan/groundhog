import childProcess = require("node:child_process");
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { HostRequestError, resultOf, send } from "../channel";
import { onEvent, release, retain } from "../state";

interface RunResult {
  status: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
}

interface RunOptions {
  cwd?: string | URL;
  env?: NodeJS.ProcessEnv;
  input?: string | Buffer;
  encoding?: BufferEncoding | null;
  stdio?: unknown;
}

function asError(error: unknown): NodeJS.ErrnoException {
  if (error instanceof HostRequestError) {
    return Object.assign(new Error(error.message), { code: error.code }) as NodeJS.ErrnoException;
  }
  return error as NodeJS.ErrnoException;
}

function run(command: string[], options: RunOptions = {}): RunResult {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.env ?? {})) {
    if (value !== undefined) env[name] = value;
  }
  const input = options.input === undefined ? undefined : Buffer.isBuffer(options.input) ? options.input.toString("utf8") : options.input;
  return resultOf<RunResult>(
    send({
      op: "child.run",
      command,
      ...(options.cwd ? { cwd: String(options.cwd) } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(input !== undefined ? { input } : {}),
    }),
  );
}

function spawnSync(command: string, args: readonly string[] = [], options: RunOptions = {}): childProcess.SpawnSyncReturns<Buffer | string> {
  try {
    const result = run([command, ...args], options);
    const encode = (text: string): Buffer | string => (options.encoding ? text : Buffer.from(text));
    const stdout = encode(result.stdout);
    const stderr = encode(result.stderr);
    return {
      pid: 0,
      output: [null, stdout, stderr],
      stdout,
      stderr,
      status: result.status,
      signal: result.signal as NodeJS.Signals | null,
    };
  } catch (error) {
    const failure = asError(error);
    return {
      pid: 0,
      output: [null, Buffer.alloc(0), Buffer.alloc(0)],
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      status: null,
      signal: null,
      error: failure,
    };
  }
}

/** Splits a simple shell command line; shell operators are not simulated. */
function tokenize(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if ("|&;<>$`()".includes(char)) {
      throw Object.assign(new Error(`shell syntax is not simulated: ${command}`), { code: "GROUNDHOG_UNSUPPORTED" });
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (quote) throw Object.assign(new Error(`unterminated quote: ${command}`), { code: "GROUNDHOG_UNSUPPORTED" });
  if (current) tokens.push(current);
  return tokens;
}

function execSync(command: string, options: RunOptions = {}): Buffer | string {
  const [file, ...args] = tokenize(command);
  const result = spawnSync(file, args, options);
  if (result.status !== 0) {
    throw Object.assign(new Error(`Command failed: ${command}\n${String(result.stderr)}`), {
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
      stderr: result.stderr,
    });
  }
  return result.stdout;
}

function execFileSync(file: string, args?: readonly string[] | RunOptions, options?: RunOptions): Buffer | string {
  const actualArgs = Array.isArray(args) ? args : [];
  const actualOptions = Array.isArray(args) ? (options ?? {}) : ((args ?? {}) as RunOptions);
  const result = spawnSync(file, actualArgs, actualOptions);
  if (result.status !== 0) {
    throw Object.assign(new Error(`Command failed: ${file} ${actualArgs.join(" ")}\n${String(result.stderr)}`), {
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
      stderr: result.stderr,
    });
  }
  return result.stdout;
}

export function installChildProcess(): void {
  const module = childProcess as unknown as Record<string, unknown>;
  module.spawnSync = spawnSync as unknown as typeof childProcess.spawnSync;
  module.spawn = spawn as unknown as typeof childProcess.spawn;
  module.exec = exec as unknown as typeof childProcess.exec;
  module.execFile = execFile as unknown as typeof childProcess.execFile;
  module.fork = fork as unknown as typeof childProcess.fork;
  module.execSync = ((command: string, options?: RunOptions) => {
    const output = execSync(command, options ?? {});
    return options?.encoding ? output : output;
  }) as unknown as typeof childProcess.execSync;
  module.execFileSync = execFileSync as unknown as typeof childProcess.execFileSync;
}

// -------------------------------------------------------------- async API

interface SpawnResult {
  pid: number;
  handle: number;
  nodeId: string;
}

const asyncChildren = new Map<number, ChildProcess>();
let nextHandle = 1;
let listenersInstalled = false;

type CloseListener = (code: number | null, signal: NodeJS.Signals | null) => void;

class ChildProcess extends EventEmitter {
  readonly pid: number;
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly handle: number;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  private readonly ipc: boolean;
  private exited = false;

  constructor(handle: number, pid: number, ipc: boolean) {
    super();
    this.handle = handle;
    this.pid = pid;
    this.ipc = ipc;
    asyncChildren.set(handle, this);
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        try {
          resultOf(send({ op: "child.write", handle, data: Buffer.from(chunk).toString("base64") }));
          callback();
        } catch (error) {
          callback(asError(error));
        }
      },
      final: (callback) => {
        try {
          resultOf(send({ op: "child.end", handle }));
          callback();
        } catch (error) {
          callback(asError(error));
        }
      },
    });
    this.stdin.on("error", () => undefined);
    this.stdout = new Readable({ read: () => undefined });
    this.stderr = new Readable({ read: () => undefined });
    retain();
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    try {
      resultOf(send({ op: "child.kill", handle: this.handle, signal }));
      this.killed = true;
      return true;
    } catch {
      return false;
    }
  }

  send(message: unknown): boolean {
    if (!this.ipc) return false;
    try {
      resultOf(send({ op: "child.send", handle: this.handle, message }));
      return true;
    } catch {
      return false;
    }
  }

  onStdout(data: string): void {
    this.stdout.push(Buffer.from(data, "base64"));
  }

  onStderr(data: string): void {
    this.stderr.push(Buffer.from(data, "base64"));
  }

  onMessage(message: unknown): void {
    this.emit("message", message);
  }

  onExit(code: number | null, signal: string | null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.signalCode = signal as NodeJS.Signals | null;
    asyncChildren.delete(this.handle);
    this.stdout.push(null);
    this.stderr.push(null);
    this.emit("exit", code, signal);
    queueMicrotask(() => {
      this.emit("close", code, signal as NodeJS.Signals | null);
      release();
    });
  }
}

function ensureChildListeners(): void {
  if (listenersInstalled) return;
  listenersInstalled = true;
  onEvent("child.stdout", (event) => asyncChildren.get(event.handle)?.onStdout(event.data));
  onEvent("child.stderr", (event) => asyncChildren.get(event.handle)?.onStderr(event.data));
  onEvent("child.message", (event) => asyncChildren.get(event.handle)?.onMessage(event.message));
  onEvent("child.exit", (event) => asyncChildren.get(event.handle)?.onExit(event.code, event.signal));
}

export interface AsyncChildOptions extends RunOptions {
  ipc?: boolean;
}

function spawn(command: string, args: readonly string[] = [], options: AsyncChildOptions = {}): ChildProcess {
  ensureChildListeners();
  const handle = nextHandle++;
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.env ?? {})) {
    if (value !== undefined) env[name] = value;
  }
  const stdio = Array.isArray(options.stdio) ? (options.stdio as unknown[]) : [];
  const ipc = options.ipc === true || stdio.includes("ipc");
  const result = resultOf<SpawnResult>(
    send({
      op: "child.spawn",
      handle,
      command: [command, ...args],
      ...(options.cwd ? { cwd: String(options.cwd) } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ipc,
    }),
  );
  return new ChildProcess(handle, result.pid, ipc);
}

type ExecCallback = (error: Error | null, stdout: string, stderr: string) => void;

function execFile(
  file: string,
  args?: readonly string[] | RunOptions | ExecCallback,
  options?: RunOptions | ExecCallback,
  callback?: ExecCallback,
): ChildProcess {
  const actualArgs = Array.isArray(args) ? args : [];
  const actualOptions: AsyncChildOptions =
    args !== undefined && !Array.isArray(args) && typeof args !== "function"
      ? (args as AsyncChildOptions)
      : typeof options === "object"
        ? (options as AsyncChildOptions)
        : {};
  const done = typeof args === "function" ? args : typeof options === "function" ? options : callback;
  const child = spawn(file, actualArgs, actualOptions);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
    const error =
      code === 0
        ? null
        : Object.assign(new Error(`Command failed: ${file} ${actualArgs.join(" ")}`), {
            code,
            signal,
            killed: child.killed,
          });
    done?.(error, stdout, stderr);
  });
  return child;
}

function exec(command: string, options?: RunOptions | ExecCallback, callback?: ExecCallback): ChildProcess {
  const [file, ...args] = tokenize(command);
  return execFile(file, args, options, callback);
}

function fork(modulePath: string, args: readonly string[] = [], options: AsyncChildOptions = {}): ChildProcess {
  return spawn(process.execPath, [modulePath, ...args], { ...options, ipc: true });
}

export function installChildProcessSide(): void {
  const raw = process.env.GROUNDHOG_CHILD_HANDLE;
  if (!raw) return;
  const handle = Number(raw);
  ensureChildListeners();
  const output = (stream: NodeJS.WriteStream, op: "child.stdout" | "child.stderr"): void => {
    stream.write = ((chunk: string | Buffer, encoding?: BufferEncoding | (() => void), callback?: () => void) => {
      const cb = typeof encoding === "function" ? encoding : callback;
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8");
      resultOf(send({ op, handle, data: data.toString("base64") }));
      cb?.();
      return true;
    }) as typeof stream.write;
  };
  output(process.stdout, "child.stdout");
  output(process.stderr, "child.stderr");

  const stdin = new Readable({ read: () => undefined });
  retain();
  onEvent("child.stdin", (event) => stdin.push(Buffer.from(event.data, "base64")));
  onEvent("child.stdinEnd", () => {
    stdin.push(null);
    release();
  });
  try {
    Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
  } catch {
    // A locked stdin keeps the real descriptor; stdin events are then unused.
  }

  if (process.env.GROUNDHOG_CHILD_IPC === "1") {
    retain();
    (process as unknown as { send: (message: unknown) => void }).send = (message: unknown) =>
      resultOf(send({ op: "child.send", handle, message }));
    onEvent("child.message", (event) => process.emit("message", event.message));
  }
}
