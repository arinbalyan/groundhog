import { EventEmitter } from "node:events";
import fs = require("node:fs");
import nodePath = require("node:path");
import stream = require("node:stream");
import type { FsCall, FsStat } from "@arinbalyan/groundhog-protocol";
import { resultOf, send } from "../channel";

type PathLike = string | Buffer | URL;
type Callback<T> = (error: NodeJS.ErrnoException | null, result?: T) => void;

function rpc<T = void>(call: FsCall, sync: boolean): T {
  return resultOf<T>(send({ op: "fs", call, sync }));
}

function pathOf(path: PathLike): string {
  if (typeof path === "string") return path;
  if (Buffer.isBuffer(path)) return path.toString();
  return path.pathname;
}

function fsError(error: unknown): NodeJS.ErrnoException {
  const source = error as { code?: string; message?: string };
  return Object.assign(new Error(source?.message ?? String(error)), { code: source?.code ?? "EIO" });
}

function encodingOf(options: unknown): BufferEncoding | null {
  if (typeof options === "string") return options as BufferEncoding;
  if (options && typeof options === "object" && "encoding" in options) {
    return ((options as { encoding?: BufferEncoding | null }).encoding ?? null) as BufferEncoding | null;
  }
  return null;
}

function dataB64(data: string | Buffer, encoding?: BufferEncoding): string {
  return (typeof data === "string" ? Buffer.from(data, encoding ?? "utf8") : data).toString("base64");
}

function readData(call: FsCall, sync: boolean): Buffer {
  return Buffer.from(rpc<string>(call, sync), "base64");
}

/** Run the RPC now (the operation starts immediately) and deliver the outcome later. */
function later<T>(run: () => T, callback: Callback<T>): void {
  let value: T | undefined;
  let error: NodeJS.ErrnoException | null = null;
  try {
    value = run();
  } catch (thrown) {
    error = fsError(thrown);
  }
  queueMicrotask(() => (error ? callback(error) : callback(null, value)));
}

class Stats {
  readonly size: number;
  readonly ino: number;
  readonly mtimeMs: number;
  readonly mtime: Date;
  readonly atime: Date;
  readonly ctime: Date;
  readonly birthtime: Date;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  private readonly stat: FsStat;

  constructor(stat: FsStat) {
    this.stat = stat;
    this.size = stat.size;
    this.ino = stat.ino;
    this.mtimeMs = stat.mtimeMs;
    this.mtime = new Date(stat.mtimeMs);
    this.atime = this.mtime;
    this.ctime = this.mtime;
    this.birthtime = this.mtime;
    this.mode = stat.isSymbolicLink ? 0o120777 : stat.isDirectory ? 0o40755 : 0o100644;
    this.uid = stat.uid;
    this.gid = stat.gid;
  }

  isFile(): boolean {
    return this.stat.isFile;
  }

  isDirectory(): boolean {
    return this.stat.isDirectory;
  }

  isSymbolicLink(): boolean {
    return this.stat.isSymbolicLink;
  }

  isBlockDevice(): boolean {
    return false;
  }

  isCharacterDevice(): boolean {
    return false;
  }

  isFIFO(): boolean {
    return false;
  }

  isSocket(): boolean {
    return false;
  }
}

/** fds 0-9 belong to stdio and the host control channel, never to the virtual disk. */
const RESERVED_FDS = 10;

class Dirent {
  constructor(
    readonly name: string,
    readonly parentPath: string,
    private readonly kind: "file" | "dir" | "link",
  ) {}

  get path(): string {
    return this.parentPath;
  }

  isFile(): boolean {
    return this.kind === "file";
  }

  isDirectory(): boolean {
    return this.kind === "dir";
  }

  isSymbolicLink(): boolean {
    return this.kind === "link";
  }

  isBlockDevice(): boolean {
    return false;
  }

  isCharacterDevice(): boolean {
    return false;
  }

  isFIFO(): boolean {
    return false;
  }

  isSocket(): boolean {
    return false;
  }
}

function direntFor(parent: string, name: string): Dirent {
  try {
    const stat = rpc<FsStat>({ name: "lstat", path: nodePath.join(parent, name) }, true);
    return new Dirent(name, parent, stat.isSymbolicLink ? "link" : stat.isDirectory ? "dir" : "file");
  } catch {
    return new Dirent(name, parent, "file");
  }
}

function readdirImpl(path: PathLike, options?: unknown): string[] | Dirent[] {
  const names = rpc<string[]>({ name: "readdir", path: pathOf(path) }, true);
  const withFileTypes = Boolean(
    options && typeof options === "object" && (options as { withFileTypes?: boolean }).withFileTypes,
  );
  return withFileTypes ? names.map((name) => direntFor(pathOf(path), name)) : names;
}

interface CpOptions {
  recursive?: boolean;
  force?: boolean;
  errorOnExist?: boolean;
}

interface RmOptions {
  recursive?: boolean;
  force?: boolean;
}

function copyFileImpl(src: PathLike, dst: PathLike, mode?: number): void {
  const from = pathOf(src);
  const to = pathOf(dst);
  if ((mode ?? 0) & fs.constants.COPYFILE_EXCL && Boolean(rpc<boolean>({ name: "exists", path: to }, true))) {
    throw Object.assign(new Error(`EEXIST: file already exists, copyfile '${from}' -> '${to}'`), { code: "EEXIST" });
  }
  const data = readData({ name: "readFile", path: from }, true);
  rpc({ name: "writeFile", path: to, data: data.toString("base64") }, true);
}

function cpImpl(src: PathLike, dst: PathLike, options?: CpOptions, depth = 0): void {
  if (depth > 100) throw Object.assign(new Error("ELOOP: too many levels of symbolic links"), { code: "ELOOP" });
  const from = pathOf(src);
  const to = pathOf(dst);
  const stat = rpc<FsStat>({ name: "stat", path: from }, true);
  if (stat.isDirectory) {
    if (!options?.recursive) {
      throw Object.assign(new Error(`ERR_FS_EISDIR: path is a directory: '${from}'`), { code: "ERR_FS_EISDIR" });
    }
    rpc({ name: "mkdir", path: to, recursive: true }, true);
    for (const name of rpc<string[]>({ name: "readdir", path: from }, true)) {
      cpImpl(nodePath.join(from, name), nodePath.join(to, name), options, depth + 1);
    }
    return;
  }
  if (rpc<boolean>({ name: "exists", path: to }, true)) {
    if (options?.force === false) {
      if (options.errorOnExist) throw Object.assign(new Error(`EEXIST: file already exists: '${to}'`), { code: "EEXIST" });
      return;
    }
  }
  copyFileImpl(from, to);
}

function rmImpl(path: PathLike, options?: RmOptions): void {
  const target = pathOf(path);
  try {
    const stat = rpc<FsStat>({ name: "lstat", path: target }, true);
    if (stat.isDirectory) {
      if (!options?.recursive) {
        rpc({ name: "rmdir", path: target }, true);
        return;
      }
      for (const name of rpc<string[]>({ name: "readdir", path: target }, true)) {
        rmImpl(nodePath.join(target, name), options);
      }
      rpc({ name: "rmdir", path: target }, true);
      return;
    }
    rpc({ name: "unlink", path: target }, true);
  } catch (error) {
    if (options?.force && (error as { code?: string }).code === "ENOENT") return;
    throw error;
  }
}

interface ReadStreamOptions {
  fd?: number;
  flags?: string;
  mode?: number;
  start?: number;
  end?: number;
  encoding?: BufferEncoding;
  autoClose?: boolean;
  emitClose?: boolean;
  highWaterMark?: number;
}

interface WriteStreamOptions {
  fd?: number;
  flags?: string;
  mode?: number;
  start?: number;
  encoding?: BufferEncoding;
  autoClose?: boolean;
  emitClose?: boolean;
  highWaterMark?: number;
}

class SimReadStream extends stream.Readable {
  private readonly fd: number;
  private pos: number;
  private readonly end: number;
  private readonly autoClose: boolean;
  private fdClosed = false;

  constructor(path: PathLike, options: ReadStreamOptions = {}) {
    super({
      encoding: options.encoding,
      highWaterMark: options.highWaterMark,
      emitClose: options.emitClose ?? true,
    });
    this.autoClose = options.autoClose ?? true;
    let fd = -1;
    try {
      fd = options.fd ?? rpc<number>({ name: "open", path: pathOf(path), flags: options.flags ?? "r", mode: options.mode }, true);
    } catch (error) {
      // Real streams report a failed open as an async 'error', never a throw.
      const failure = fsError(error);
      queueMicrotask(() => this.destroy(failure));
    }
    this.fd = fd;
    this.pos = options.start ?? 0;
    this.end = options.end ?? Infinity;
    if (fd >= 0) {
      queueMicrotask(() => {
        if (this.destroyed) return;
        this.emit("open", this.fd);
        this.emit("ready");
      });
    }
  }

  _read(size: number): void {
    if (this.destroyed || this.fd < 0) return;
    if (this.pos > this.end) {
      this.push(null);
      this.finish();
      return;
    }
    const length = Math.max(0, Math.min(size, this.end - this.pos + 1));
    try {
      const data = readData({ name: "read", fd: this.fd, length, position: this.pos }, true);
      this.pos += data.length;
      if (data.length === 0) {
        this.push(null);
        this.finish();
      } else {
        this.push(data);
      }
    } catch (error) {
      this.destroy(fsError(error));
    }
  }

  private finish(): void {
    if (!this.autoClose) return;
    // Destroy after 'end', not before it: destroying synchronously after
    // push(null) drops the pending end event and the consumer never sees it.
    if (this.readableEnded) this.destroy();
    else this.once("end", () => this.destroy());
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    if (this.autoClose && !this.fdClosed && this.fd >= 0) {
      this.fdClosed = true;
      try {
        rpc({ name: "close", fd: this.fd }, true);
      } catch {
        // already closed
      }
    }
    callback(error);
  }
}

class SimWriteStream extends stream.Writable {
  private readonly fd: number;
  private pos: number;
  private readonly autoClose: boolean;
  private fdClosed = false;

  constructor(path: PathLike, options: WriteStreamOptions = {}) {
    super({
      decodeStrings: true,
      defaultEncoding: options.encoding ?? "utf8",
      highWaterMark: options.highWaterMark,
      emitClose: options.emitClose ?? true,
    });
    this.autoClose = options.autoClose ?? true;
    this.fd =
      options.fd ?? rpc<number>({ name: "open", path: pathOf(path), flags: options.flags ?? "w", mode: options.mode }, true);
    this.pos = options.start ?? 0;
    queueMicrotask(() => {
      if (this.destroyed) return;
      this.emit("open", this.fd);
      this.emit("ready");
    });
  }

  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    try {
      const written = rpc<number>(
        { name: "write", fd: this.fd, data: chunk.toString("base64"), position: this.pos },
        true,
      );
      this.pos += written;
      callback();
    } catch (error) {
      callback(fsError(error));
    }
  }

  _final(callback: (error?: Error | null) => void): void {
    if (this.autoClose) this.close();
    callback();
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    if (this.autoClose) this.close();
    callback(error);
  }

  private close(): void {
    if (this.fdClosed) return;
    this.fdClosed = true;
    try {
      rpc({ name: "close", fd: this.fd }, true);
    } catch {
      // already closed
    }
  }
}

interface WatchOptions {
  recursive?: boolean;
  encoding?: BufferEncoding;
}

function watchSnapshot(target: string, recursive: boolean): Map<string, string> {
  const entries = new Map<string, string>();
  const visit = (absolute: string, relative: string): void => {
    let stat: Stats;
    try {
      stat = new Stats(rpc<FsStat>({ name: "stat", path: absolute }, true));
    } catch {
      return;
    }
    entries.set(relative, `${stat.mtimeMs}:${stat.size}:${stat.isDirectory() ? "d" : "f"}`);
    if (!recursive || !stat.isDirectory()) return;
    let names: string[];
    try {
      names = rpc<string[]>({ name: "readdir", path: absolute }, true);
    } catch {
      return;
    }
    for (const name of names) {
      visit(nodePath.join(absolute, name), relative ? `${relative}/${name}` : name);
    }
  };
  visit(target, "");
  return entries;
}

/**
 * fs.watch is a polling watcher over the virtual disk: the host has no
 * change-notification stream, and polling keeps the result deterministic
 * because the interval is a simulated timer.
 */
class SimFSWatcher extends EventEmitter {
  private readonly timer: ReturnType<typeof setInterval>;
  private previous: Map<string, string>;
  private closed = false;

  constructor(
    private readonly target: string,
    private readonly recursive: boolean,
    listener?: (eventType: string, filename: string) => void,
  ) {
    super();
    if (listener) this.on("change", listener);
    this.previous = watchSnapshot(target, recursive);
    this.timer = setInterval(() => this.poll(), 50);
  }

  private poll(): void {
    if (this.closed) return;
    const next = watchSnapshot(this.target, this.recursive);
    for (const [name, signature] of next) {
      const old = this.previous.get(name);
      if (old === undefined) this.emit("change", "rename", name || nodePath.basename(this.target));
      else if (old !== signature) this.emit("change", "change", name || nodePath.basename(this.target));
    }
    for (const name of this.previous.keys()) {
      if (!next.has(name)) this.emit("change", "rename", name || nodePath.basename(this.target));
    }
    this.previous = next;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    queueMicrotask(() => this.emit("close"));
  }

  ref(): this {
    return this;
  }

  unref(): this {
    return this;
  }
}

export function installFs(): void {
  const module = fs as unknown as Record<string, unknown>;
  // Captured before the shims replace them: real fds must keep working even
  // if a call for them is routed through a shim.
  const realReadSync = fs.readSync.bind(fs);
  const realWriteSync = fs.writeSync.bind(fs);
  const realCloseSync = fs.closeSync.bind(fs);
  const realFsyncSync = fs.fsyncSync.bind(fs);
  const realFstatSync = fs.fstatSync.bind(fs);
  const realFtruncateSync = fs.ftruncateSync.bind(fs);

  module.readFileSync = ((path: PathLike, options?: unknown) => {
    const data =
      typeof path === "number"
        ? readData({ name: "readFileFd", fd: path }, true)
        : readData({ name: "readFile", path: pathOf(path) }, true);
    const encoding = encodingOf(options);
    return encoding ? data.toString(encoding) : data;
  }) as unknown as typeof fs.readFileSync;

  module.readFile = ((path: PathLike, options: unknown, callback?: Callback<Buffer | string>) => {
    const cb = (typeof options === "function" ? options : callback) as Callback<Buffer | string>;
    const encoding = typeof options === "function" ? null : encodingOf(options);
    later(() => {
      const data =
        typeof path === "number"
          ? readData({ name: "readFileFd", fd: path }, false)
          : readData({ name: "readFile", path: pathOf(path) }, false);
      return encoding ? data.toString(encoding) : data;
    }, cb);
  }) as unknown as typeof fs.readFile;

  module.writeFileSync = ((path: PathLike, data: string | Buffer, options?: unknown) => {
    const payload = dataB64(data, encodingOf(options) ?? undefined);
    if (typeof path === "number") {
      rpc({ name: "write", fd: path, data: payload, position: null }, true);
      return;
    }
    rpc({ name: "writeFile", path: pathOf(path), data: payload }, true);
  }) as unknown as typeof fs.writeFileSync;

  module.writeFile = ((path: PathLike, data: string | Buffer, options: unknown, callback?: Callback<void>) => {
    const cb = (typeof options === "function" ? options : callback) as Callback<void>;
    const encoding = typeof options === "function" ? null : encodingOf(options);
    later(() => {
      const payload = dataB64(data, encoding ?? undefined);
      if (typeof path === "number") rpc({ name: "write", fd: path, data: payload, position: null }, false);
      else rpc({ name: "writeFile", path: pathOf(path), data: payload }, false);
    }, cb);
  }) as unknown as typeof fs.writeFile;

  module.appendFileSync = ((path: PathLike, data: string | Buffer, options?: unknown) => {
    const payload = dataB64(data, encodingOf(options) ?? undefined);
    if (typeof path === "number") {
      rpc({ name: "write", fd: path, data: payload, position: null }, true);
      return;
    }
    rpc({ name: "appendFile", path: pathOf(path), data: payload }, true);
  }) as unknown as typeof fs.appendFileSync;

  module.appendFile = ((path: PathLike, data: string | Buffer, options: unknown, callback?: Callback<void>) => {
    const cb = (typeof options === "function" ? options : callback) as Callback<void>;
    const encoding = typeof options === "function" ? null : encodingOf(options);
    later(() => {
      const payload = dataB64(data, encoding ?? undefined);
      if (typeof path === "number") rpc({ name: "write", fd: path, data: payload, position: null }, false);
      else rpc({ name: "appendFile", path: pathOf(path), data: payload }, false);
    }, cb);
  }) as unknown as typeof fs.appendFile;

  module.openSync = ((path: PathLike, flags: string | number = "r", mode?: number) =>
    rpc<number>({ name: "open", path: pathOf(path), flags: String(flags), mode }, true)) as unknown as typeof fs.openSync;

  module.open = ((path: PathLike, flags: string | number, modeOrCallback?: number | Callback<number>, callback?: Callback<number>) => {
    const cb = (typeof modeOrCallback === "function" ? modeOrCallback : callback) as Callback<number>;
    const mode = typeof modeOrCallback === "number" ? modeOrCallback : undefined;
    later(() => rpc<number>({ name: "open", path: pathOf(path), flags: String(flags), mode }, false), cb);
  }) as unknown as typeof fs.open;

  module.closeSync = ((fd: number) => {
    if (fd < RESERVED_FDS) {
      realCloseSync(fd);
      return;
    }
    rpc({ name: "close", fd }, true);
  }) as unknown as typeof fs.closeSync;

  module.close = ((fd: number, callback: Callback<void>) => {
    later(() => {
      rpc({ name: "close", fd }, false);
    }, callback);
  }) as unknown as typeof fs.close;

  module.fsyncSync = ((fd: number) => {
    if (fd < RESERVED_FDS) {
      realFsyncSync(fd);
      return;
    }
    rpc({ name: "fsync", fd }, true);
  }) as unknown as typeof fs.fsyncSync;

  module.fsync = ((fd: number, callback: Callback<void>) => {
    later(() => {
      rpc({ name: "fsync", fd }, false);
    }, callback);
  }) as unknown as typeof fs.fsync;

  // fdatasync only guarantees the data; fsync is a correct superset here.
  module.fdatasyncSync = module.fsyncSync as unknown as typeof fs.fdatasyncSync;
  module.fdatasync = module.fsync as unknown as typeof fs.fdatasync;

  module.readSync = ((fd: number, buffer: NodeJS.ArrayBufferView, offset = 0, length = buffer.byteLength - offset, position: number | null = null) => {
    if (fd < RESERVED_FDS) return realReadSync(fd, buffer, offset, length, position) as number;
    const data = readData({ name: "read", fd, length, position }, true);
    const view = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
    data.copy(view);
    return data.length;
  }) as unknown as typeof fs.readSync;

  module.read = ((fd: number, buffer: NodeJS.ArrayBufferView, ...args: unknown[]) => {
    const callback = args.pop() as (error: NodeJS.ErrnoException | null, bytes: number, buffer: NodeJS.ArrayBufferView) => void;
    let offset = 0;
    let length = buffer.byteLength;
    let position: number | null = null;
    if (typeof args[0] === "number") {
      offset = args[0];
      length = typeof args[1] === "number" ? args[1] : buffer.byteLength - offset;
      position = typeof args[2] === "number" ? args[2] : null;
    }
    later(() => {
      const data = readData({ name: "read", fd, length, position }, false);
      new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length).set(data);
      return data.length;
    }, (error, bytes) => callback(error, bytes ?? 0, buffer));
  }) as unknown as typeof fs.read;

  module.writeSync = ((fd: number, data: string | Buffer, ...args: unknown[]) => {
    if (fd < RESERVED_FDS) return (realWriteSync as (...inner: unknown[]) => number)(fd, data, ...args);
    if (typeof data === "string") {
      let position: number | null = null;
      let encoding: BufferEncoding = "utf8";
      for (const arg of args) {
        if (typeof arg === "number") position = arg;
        else if (typeof arg === "string") encoding = arg as BufferEncoding;
      }
      return rpc<number>({ name: "write", fd, data: dataB64(data, encoding), position }, true);
    }
    const offset = typeof args[0] === "number" ? args[0] : 0;
    const length = typeof args[1] === "number" ? args[1] : data.byteLength - offset;
    const position = typeof args[2] === "number" ? args[2] : null;
    const slice = data.subarray(offset, offset + length);
    return rpc<number>({ name: "write", fd, data: slice.toString("base64"), position }, true);
  }) as unknown as typeof fs.writeSync;

  module.write = ((fd: number, data: string | Buffer, ...args: unknown[]) => {
    const callback = args.pop() as (error: NodeJS.ErrnoException | null, written: number, data: string | Buffer) => void;
    let call: FsCall;
    if (typeof data === "string") {
      let position: number | null = null;
      let encoding: BufferEncoding = "utf8";
      for (const arg of args) {
        if (typeof arg === "number") position = arg;
        else if (typeof arg === "string") encoding = arg as BufferEncoding;
      }
      call = { name: "write", fd, data: dataB64(data, encoding), position };
    } else {
      const offset = typeof args[0] === "number" ? args[0] : 0;
      const length = typeof args[1] === "number" ? args[1] : data.byteLength - offset;
      const position = typeof args[2] === "number" ? args[2] : null;
      call = { name: "write", fd, data: data.subarray(offset, offset + length).toString("base64"), position };
    }
    later(() => rpc<number>(call, false), (error, written) => callback(error, written ?? 0, data));
  }) as unknown as typeof fs.write;

  module.statSync = ((path: PathLike) => new Stats(rpc<FsStat>({ name: "stat", path: pathOf(path) }, true))) as unknown as typeof fs.statSync;
  module.lstatSync = ((path: PathLike) => new Stats(rpc<FsStat>({ name: "lstat", path: pathOf(path) }, true))) as unknown as typeof fs.lstatSync;

  module.stat = ((path: PathLike, callback: Callback<Stats>) => {
    later(() => new Stats(rpc<FsStat>({ name: "stat", path: pathOf(path) }, false)), callback);
  }) as unknown as typeof fs.stat;
  module.lstat = ((path: PathLike, callback: Callback<Stats>) => {
    later(() => new Stats(rpc<FsStat>({ name: "lstat", path: pathOf(path) }, false)), callback);
  }) as unknown as typeof fs.lstat;

  module.symlinkSync = ((target: PathLike, path: PathLike) =>
    rpc({ name: "symlink", target: pathOf(target), path: pathOf(path) }, true)) as unknown as typeof fs.symlinkSync;
  module.symlink = ((target: PathLike, path: PathLike, type: unknown, callback?: Callback<void>) => {
    const cb = (typeof type === "function" ? type : callback) as Callback<void>;
    later(() => rpc({ name: "symlink", target: pathOf(target), path: pathOf(path) }, false), cb);
  }) as unknown as typeof fs.symlink;

  module.readlinkSync = ((path: PathLike) => rpc<string>({ name: "readlink", path: pathOf(path) }, true)) as unknown as typeof fs.readlinkSync;
  module.readlink = ((path: PathLike, callback: Callback<string>) => {
    later(() => rpc<string>({ name: "readlink", path: pathOf(path) }, false), callback);
  }) as unknown as typeof fs.readlink;

  module.realpathSync = ((path: PathLike) => rpc<string>({ name: "realpath", path: pathOf(path) }, true)) as unknown as typeof fs.realpathSync;
  (module.realpathSync as unknown as Record<string, unknown>).native = module.realpathSync;

  module.realpath = ((path: PathLike, options: unknown, callback?: Callback<string>) => {
    const cb = (typeof options === "function" ? options : callback) as Callback<string>;
    later(() => rpc<string>({ name: "realpath", path: pathOf(path) }, false), cb);
  }) as unknown as typeof fs.realpath;
  (module.realpath as unknown as Record<string, unknown>).native = module.realpath;

  module.truncateSync = ((path: PathLike, length = 0) =>
    rpc({ name: "truncate", path: pathOf(path), length: Number(length) }, true)) as unknown as typeof fs.truncateSync;
  module.truncate = ((path: PathLike, length: number, callback?: Callback<void>) => {
    const cb = (typeof length === "function" ? length : callback) as Callback<void>;
    const size = typeof length === "function" ? 0 : length;
    later(() => rpc({ name: "truncate", path: pathOf(path), length: Number(size) }, false), cb);
  }) as unknown as typeof fs.truncate;

  module.ftruncateSync = ((fd: number, length = 0) =>
    fd < RESERVED_FDS
      ? realFtruncateSync(fd, length)
      : rpc({ name: "ftruncate", fd, length: Number(length) }, true)) as unknown as typeof fs.ftruncateSync;
  module.ftruncate = ((fd: number, length: number, callback?: Callback<void>) => {
    const cb = (typeof length === "function" ? length : callback) as Callback<void>;
    const size = typeof length === "function" ? 0 : length;
    later(() => rpc({ name: "ftruncate", fd, length: Number(size) }, false), cb);
  }) as unknown as typeof fs.ftruncate;

  // Ownership and permission bits are not modeled on the virtual disk: every
  // file belongs to the simulated user, so these calls are accepted no-ops.
  module.chown = ((_path: PathLike, _uid: number, _gid: number, callback: () => void) => queueMicrotask(callback)) as unknown as typeof fs.chown;
  module.chownSync = (() => undefined) as unknown as typeof fs.chownSync;
  module.lchown = ((_path: PathLike, _uid: number, _gid: number, callback: () => void) => queueMicrotask(callback)) as unknown as typeof fs.lchown;
  module.lchownSync = (() => undefined) as unknown as typeof fs.lchownSync;
  module.fchown = ((fd: number, _uid: number, _gid: number, callback: () => void) => queueMicrotask(callback)) as unknown as typeof fs.fchown;
  module.fchownSync = (() => undefined) as unknown as typeof fs.fchownSync;
  module.chmod = ((_path: PathLike, _mode: number, callback: () => void) => queueMicrotask(callback)) as unknown as typeof fs.chmod;
  module.chmodSync = (() => undefined) as unknown as typeof fs.chmodSync;
  module.lchmod = ((_path: PathLike, _mode: number, callback: () => void) => queueMicrotask(callback)) as unknown as typeof fs.lchmod;
  module.lchmodSync = (() => undefined) as unknown as typeof fs.lchmodSync;
  module.fchmod = ((fd: number, _mode: number, callback: () => void) => queueMicrotask(callback)) as unknown as typeof fs.fchmod;
  module.fchmodSync = (() => undefined) as unknown as typeof fs.fchmodSync;

  module.fstatSync = ((fd: number) =>
    fd < RESERVED_FDS ? realFstatSync(fd) : new Stats(rpc<FsStat>({ name: "fstat", fd }, true))) as unknown as typeof fs.fstatSync;
  module.fstat = ((fd: number, callback: Callback<Stats>) => {
    later(() => new Stats(rpc<FsStat>({ name: "fstat", fd }, false)), callback);
  }) as unknown as typeof fs.fstat;

  module.readdirSync = ((path: PathLike, options?: unknown) =>
    readdirImpl(path, options)) as unknown as typeof fs.readdirSync;
  module.readdir = ((path: PathLike, options: unknown, callback?: Callback<string[] | Dirent[]>) => {
    const cb = (typeof options === "function" ? options : callback) as Callback<string[] | Dirent[]>;
    const opts = typeof options === "function" ? undefined : options;
    later(() => readdirImpl(path, opts), cb);
  }) as unknown as typeof fs.readdir;

  module.mkdirSync = ((path: PathLike, options?: unknown) => {
    const recursive = options === true || (typeof options === "object" && options !== null && "recursive" in options && Boolean((options as { recursive?: boolean }).recursive));
    return rpc({ name: "mkdir", path: pathOf(path), recursive: Boolean(recursive) }, true);
  }) as unknown as typeof fs.mkdirSync;

  const tempDir = (prefix: PathLike): string => {
    const base = pathOf(prefix);
    for (let attempt = 0; attempt < 16; attempt++) {
      const suffix = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
      const dir = `${base}${suffix}`;
      try {
        rpc({ name: "mkdir", path: dir, recursive: false }, true);
        return dir;
      } catch (error) {
        if ((error as { code?: string }).code === "EEXIST") continue;
        throw error;
      }
    }
    throw new Error(`EEXIST: could not create a unique temporary directory for ${base}`);
  };

  module.mkdtempSync = ((prefix: PathLike) => tempDir(prefix)) as unknown as typeof fs.mkdtempSync;

  module.mkdtemp = ((prefix: PathLike, callback: Callback<string>) => {
    later(() => tempDir(prefix), callback);
  }) as unknown as typeof fs.mkdtemp;

  module.mkdir = ((path: PathLike, options: unknown, callback?: Callback<string | undefined>) => {
    const cb = (typeof options === "function" ? options : callback) as Callback<string | undefined>;
    const recursive = options === true || (typeof options === "object" && options !== null && "recursive" in options && Boolean((options as { recursive?: boolean }).recursive));
    later(() => {
      rpc({ name: "mkdir", path: pathOf(path), recursive: Boolean(recursive) }, false);
      return recursive ? pathOf(path) : undefined;
    }, cb);
  }) as unknown as typeof fs.mkdir;

  module.unlinkSync = ((path: PathLike) => {
    rpc({ name: "unlink", path: pathOf(path) }, true);
  }) as unknown as typeof fs.unlinkSync;
  module.unlink = ((path: PathLike, callback: Callback<void>) => {
    later(() => {
      rpc({ name: "unlink", path: pathOf(path) }, false);
    }, callback);
  }) as unknown as typeof fs.unlink;

  module.rmdirSync = ((path: PathLike) => {
    rpc({ name: "rmdir", path: pathOf(path) }, true);
  }) as unknown as typeof fs.rmdirSync;
  module.rmdir = ((path: PathLike, callback: Callback<void>) => {
    later(() => {
      rpc({ name: "rmdir", path: pathOf(path) }, false);
    }, callback);
  }) as unknown as typeof fs.rmdir;

  module.copyFileSync = ((src: PathLike, dst: PathLike, mode?: number) => {
    copyFileImpl(src, dst, mode);
  }) as unknown as typeof fs.copyFileSync;
  module.copyFile = ((src: PathLike, dst: PathLike, mode: unknown, callback?: Callback<void>) => {
    const cb = (typeof mode === "function" ? mode : callback) as Callback<void>;
    const flags = typeof mode === "number" ? mode : undefined;
    later(() => copyFileImpl(src, dst, flags), cb);
  }) as unknown as typeof fs.copyFile;

  module.cpSync = ((src: PathLike, dst: PathLike, options?: CpOptions) => {
    cpImpl(src, dst, options);
  }) as unknown as typeof fs.cpSync;
  module.cp = ((src: PathLike, dst: PathLike, options: unknown, callback?: Callback<void>) => {
    const cb = (typeof options === "function" ? options : callback) as Callback<void>;
    const opts = typeof options === "function" ? undefined : (options as CpOptions);
    later(() => cpImpl(src, dst, opts), cb);
  }) as unknown as typeof fs.cp;

  module.rmSync = ((path: PathLike, options?: RmOptions) => {
    rmImpl(path, options);
  }) as unknown as typeof fs.rmSync;
  module.rm = ((path: PathLike, options: unknown, callback?: Callback<void>) => {
    const cb = (typeof options === "function" ? options : callback) as Callback<void>;
    const opts = typeof options === "function" ? undefined : (options as RmOptions);
    later(() => rmImpl(path, opts), cb);
  }) as unknown as typeof fs.rm;

  module.renameSync = ((from: PathLike, to: PathLike) => {
    rpc({ name: "rename", from: pathOf(from), to: pathOf(to) }, true);
  }) as unknown as typeof fs.renameSync;
  module.rename = ((from: PathLike, to: PathLike, callback: Callback<void>) => {
    later(() => {
      rpc({ name: "rename", from: pathOf(from), to: pathOf(to) }, false);
    }, callback);
  }) as unknown as typeof fs.rename;

  module.existsSync = ((path: PathLike) => Boolean(rpc<boolean>({ name: "exists", path: pathOf(path) }, true))) as unknown as typeof fs.existsSync;
  module.exists = ((path: PathLike, callback: (exists: boolean) => void) => {
    later(() => Boolean(rpc<boolean>({ name: "exists", path: pathOf(path) }, false)), (error, exists) => callback(!error && Boolean(exists)));
  }) as unknown as typeof fs.exists;

  module.accessSync = ((path: PathLike) => {
    if (!rpc<boolean>({ name: "exists", path: pathOf(path) }, true)) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, access '${pathOf(path)}'`), { code: "ENOENT" });
    }
  }) as unknown as typeof fs.accessSync;
  module.access = ((path: PathLike, modeOrCallback: unknown, callback?: Callback<void>) => {
    const cb = (typeof modeOrCallback === "function" ? modeOrCallback : callback) as Callback<void>;
    later(() => {
      if (!rpc<boolean>({ name: "exists", path: pathOf(path) }, false)) {
        throw Object.assign(new Error(`ENOENT: no such file or directory, access '${pathOf(path)}'`), { code: "ENOENT" });
      }
    }, cb);
  }) as unknown as typeof fs.access;

  module.createReadStream = ((path: PathLike, options?: ReadStreamOptions) =>
    new SimReadStream(path, options)) as unknown as typeof fs.createReadStream;
  module.createWriteStream = ((path: PathLike, options?: WriteStreamOptions) =>
    new SimWriteStream(path, options)) as unknown as typeof fs.createWriteStream;
  module.watch = ((filename: PathLike, options?: unknown, listener?: unknown) => {
    const opts = (typeof options === "function" ? {} : (options ?? {})) as WatchOptions;
    const callback = (typeof options === "function" ? options : listener) as
      | ((eventType: string, filename: string) => void)
      | undefined;
    return new SimFSWatcher(pathOf(filename), Boolean(opts.recursive), callback) as unknown as fs.FSWatcher;
  }) as unknown as typeof fs.watch;
  module.ReadStream = SimReadStream as unknown as typeof fs.ReadStream;
  module.WriteStream = SimWriteStream as unknown as typeof fs.WriteStream;

  const promises = module.promises as Record<string, unknown>;
  if (promises) {
    const wrap = <T>(fn: (...args: never[]) => void): ((...args: unknown[]) => Promise<T>) =>
      ((...args: unknown[]) =>
        new Promise<T>((resolve, reject) => {
          (fn as unknown as (...inner: unknown[]) => void)(...args, (error: NodeJS.ErrnoException | null, value: T) => {
            if (error) reject(error);
            else resolve(value);
          });
        })) as (...args: unknown[]) => Promise<T>;
    promises.readFile = wrap<Buffer | string>(module.readFile as never);
    promises.writeFile = wrap<void>(module.writeFile as never);
    promises.appendFile = wrap<void>(module.appendFile as never);
    promises.open = wrap<number>(module.open as never);
    promises.chown = (async () => undefined) as unknown as typeof promises.chown;
    promises.chmod = (async () => undefined) as unknown as typeof promises.chmod;
    promises.lchown = (async () => undefined) as unknown as typeof promises.lchown;
    promises.stat = wrap<Stats>(module.stat as never);
    promises.lstat = wrap<Stats>(module.lstat as never);
    promises.symlink = wrap<void>(module.symlink as never);
    promises.readlink = wrap<string>(module.readlink as never);
    promises.realpath = wrap<string>(module.realpath as never);
    promises.truncate = wrap<void>(module.truncate as never);
    promises.readdir = wrap<string[]>(module.readdir as never);
    promises.mkdir = wrap<string | undefined>(module.mkdir as never);
    promises.unlink = wrap<void>(module.unlink as never);
    promises.rename = wrap<void>(module.rename as never);
    promises.access = wrap<void>(module.access as never);
    promises.copyFile = wrap<void>(module.copyFile as never);
    promises.cp = wrap<void>(module.cp as never);
    promises.rm = wrap<void>(module.rm as never);
    promises.rmdir = wrap<void>(module.rmdir as never);
  }
}
