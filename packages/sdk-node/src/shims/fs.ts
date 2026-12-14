import fs = require("node:fs");
import type { FsCall, FsStat } from "@groundhog/protocol";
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

  module.fstatSync = ((fd: number) =>
    fd < RESERVED_FDS ? realFstatSync(fd) : new Stats(rpc<FsStat>({ name: "fstat", fd }, true))) as unknown as typeof fs.fstatSync;
  module.fstat = ((fd: number, callback: Callback<Stats>) => {
    later(() => new Stats(rpc<FsStat>({ name: "fstat", fd }, false)), callback);
  }) as unknown as typeof fs.fstat;

  module.readdirSync = ((path: PathLike) => rpc<string[]>({ name: "readdir", path: pathOf(path) }, true)) as unknown as typeof fs.readdirSync;
  module.readdir = ((path: PathLike, options: unknown, callback?: Callback<string[]>) => {
    const cb = (typeof options === "function" ? options : callback) as Callback<string[]>;
    later(() => rpc<string[]>({ name: "readdir", path: pathOf(path) }, false), cb);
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
  }
}
