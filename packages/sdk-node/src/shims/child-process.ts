import childProcess = require("node:child_process");
import { HostRequestError, resultOf, send } from "../channel";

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
  module.execSync = ((command: string, options?: RunOptions) => {
    const output = execSync(command, options ?? {});
    return options?.encoding ? output : output;
  }) as unknown as typeof childProcess.execSync;
  module.execFileSync = execFileSync as unknown as typeof childProcess.execFileSync;
}
