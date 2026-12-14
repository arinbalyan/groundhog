import * as realFs from "node:fs";
import * as nodePath from "node:path";
import type { FsStat } from "@groundhog/protocol";

export class DiskError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "DiskError";
  }
}

interface VFile {
  data: Buffer;
  durable: Buffer;
  mtimeMs: number;
}

interface Handle {
  fd: number;
  path: string;
  readable: boolean;
  writable: boolean;
  append: boolean;
  position: number;
}

/**
 * Per-node virtual filesystem with a page-cache / durable split.
 *
 * Writes are immediately visible, but only `fsync` makes them durable. A crash
 * throws away every un-synced byte, which is exactly what an app that acks
 * before fsync gets wrong.
 */
export class VirtualDisk {
  private readonly files = new Map<string, VFile>();
  private readonly dirs = new Set<string>(["/"]);
  private readonly handles = new Map<number, Handle>();
  /** Paths the app deleted or replaced: never fall back to the real disk again. */
  private readonly shadowed = new Set<string>();
  private nextFd = 3;

  constructor(
    initial: Record<string, string>,
    private readonly root: string,
    startTime = 0,
  ) {
    this.dirs.add(this.normalize(this.root));
    for (const [rawPath, content] of Object.entries(initial)) {
      const path = this.normalize(rawPath);
      // Initial files imply their whole parent chain exists.
      let parent = nodePath.posix.dirname(path);
      while (parent !== "/" && !this.dirs.has(parent)) {
        this.dirs.add(parent);
        parent = nodePath.posix.dirname(parent);
      }
      const data = Buffer.from(content, "utf8");
      this.files.set(path, { data, durable: Buffer.from(data), mtimeMs: startTime });
    }
  }

  normalize(path: string): string {
    const absolute = nodePath.isAbsolute(path) ? path : nodePath.resolve(this.root, path);
    return nodePath.posix.normalize(absolute.replace(/\\/g, "/"));
  }

  /** Path relative to the app root, for machine-independent traces. */
  displayPath(path: string): string {
    const normalized = this.normalize(path);
    const rel = nodePath.relative(this.root, normalized);
    return rel === "" ? "." : rel.startsWith("..") ? normalized : rel;
  }

  private ensureParent(path: string): void {
    const parent = nodePath.posix.dirname(path);
    if (parent === "/" || this.dirs.has(parent)) return;
    if (!this.shadowed.has(parent) && this.realStats(parent)?.isDirectory()) {
      this.dirs.add(parent);
      return;
    }
    throw new DiskError("ENOENT", `no such directory: ${parent}`);
  }

  private realStats(key: string): realFs.Stats | undefined {
    if (this.shadowed.has(key)) return undefined;
    try {
      return realFs.statSync(key);
    } catch {
      return undefined;
    }
  }

  /**
   * Import a real file on first access. App code and its dependencies live on
   * the real disk; once a path is touched it becomes part of the simulation.
   */
  private materialize(key: string): VFile | undefined {
    const existing = this.files.get(key);
    if (existing) return existing;
    const stats = this.realStats(key);
    if (!stats || !stats.isFile()) return undefined;
    let data: Buffer;
    try {
      data = realFs.readFileSync(key);
    } catch {
      return undefined;
    }
    const file: VFile = { data, durable: Buffer.from(data), mtimeMs: stats.mtimeMs };
    this.files.set(key, file);
    return file;
  }

  private mustFile(path: string): VFile {
    const file = this.files.get(path);
    if (!file) throw new DiskError("ENOENT", `no such file: ${path}`);
    return file;
  }

  private mustHandle(fd: number): Handle {
    const handle = this.handles.get(fd);
    if (!handle) throw new DiskError("EBADF", `bad file descriptor: ${fd}`);
    return handle;
  }

  open(path: string, flags: string, now: number): number {
    const key = this.normalize(path);
    const isDir = this.dirs.has(key);
    const exists = Boolean(this.files.get(key) ?? (isDir ? undefined : this.materialize(key))) || isDir;
    const readable = flags.includes("r") || flags.includes("+");
    const writable = flags.includes("w") || flags.includes("a") || flags.includes("+");
    const append = flags.includes("a");
    if (flags.includes("x") && exists) throw new DiskError("EEXIST", `file exists: ${key}`);
    if (!exists && !writable) throw new DiskError("ENOENT", `no such file: ${key}`);
    if (isDir) throw new DiskError("EISDIR", `is a directory: ${key}`);
    if (writable && !exists) {
      this.ensureParent(key);
      this.files.set(key, { data: Buffer.alloc(0), durable: Buffer.alloc(0), mtimeMs: now });
    }
    if (flags.includes("w")) {
      const file = this.mustFile(key);
      file.data = Buffer.alloc(0);
      file.mtimeMs = now;
    }
    const fd = this.nextFd++;
    this.handles.set(fd, { fd, path: key, readable, writable, append, position: 0 });
    return fd;
  }

  read(fd: number, length: number, position: number | null): Buffer {
    const handle = this.mustHandle(fd);
    if (!handle.readable) throw new DiskError("EBADF", `fd ${fd} is not readable`);
    const file = this.mustFile(handle.path);
    const offset = position === null ? handle.position : position;
    const chunk = file.data.subarray(offset, offset + length);
    if (position === null) handle.position += chunk.length;
    return Buffer.from(chunk);
  }

  write(fd: number, data: Buffer, position: number | null, now: number): number {
    const handle = this.mustHandle(fd);
    if (!handle.writable) throw new DiskError("EBADF", `fd ${fd} is not writable`);
    const file = this.mustFile(handle.path);
    const offset = position === null ? (handle.append ? file.data.length : handle.position) : position;
    const end = offset + data.length;
    if (end > file.data.length) {
      const grown = Buffer.alloc(end);
      file.data.copy(grown, 0);
      file.data = grown;
    }
    data.copy(file.data, offset);
    if (position === null) handle.position = end;
    file.mtimeMs = now;
    return data.length;
  }

  fsync(fd: number): void {
    const handle = this.mustHandle(fd);
    const file = this.files.get(handle.path);
    if (file) file.durable = Buffer.from(file.data);
  }

  close(fd: number): void {
    if (!this.handles.delete(fd)) throw new DiskError("EBADF", `bad file descriptor: ${fd}`);
  }

  positionForFd(fd: number): number {
    const handle = this.handles.get(fd);
    if (!handle) throw new DiskError("EBADF", `bad file descriptor ${fd}`);
    return handle.position;
  }

  pathForFd(fd: number): string | undefined {
    return this.handles.get(fd)?.path;
  }

  stat(path: string, now: number): FsStat {
    const key = this.normalize(path);
    const file = this.files.get(key) ?? this.materialize(key);
    if (file) return { size: file.data.length, mtimeMs: file.mtimeMs, isFile: true, isDirectory: false };
    if (this.dirs.has(key)) return { size: 0, mtimeMs: now, isFile: false, isDirectory: true };
    const stats = this.realStats(key);
    if (stats) {
      return { size: stats.size, mtimeMs: stats.mtimeMs, isFile: stats.isFile(), isDirectory: stats.isDirectory() };
    }
    throw new DiskError("ENOENT", `no such file or directory: ${key}`);
  }

  readdir(path: string): string[] {
    const key = this.normalize(path);
    const realDir = this.realStats(key)?.isDirectory() ?? false;
    if (!this.dirs.has(key) && !realDir) throw new DiskError("ENOENT", `no such directory: ${key}`);
    const prefix = key === "/" ? "/" : `${key}/`;
    const names = new Set<string>();
    for (const candidate of [...this.files.keys(), ...this.dirs]) {
      if (!candidate.startsWith(prefix) || candidate === key) continue;
      const rest = candidate.slice(prefix.length);
      const first = rest.split("/")[0];
      if (first && !this.shadowed.has(`${prefix}${first}`)) names.add(first);
    }
    if (realDir) {
      try {
        for (const name of realFs.readdirSync(key)) {
          if (!this.shadowed.has(`${prefix}${name}`)) names.add(name);
        }
      } catch {
        // raced away; the virtual view is still valid
      }
    }
    return [...names].sort();
  }

  mkdir(path: string, recursive: boolean): void {
    const key = this.normalize(path);
    if (this.dirs.has(key)) {
      if (recursive) return;
      throw new DiskError("EEXIST", `directory exists: ${key}`);
    }
    if (this.files.has(key)) throw new DiskError("EEXIST", `file exists: ${key}`);
    if (!recursive && this.realStats(key)) throw new DiskError("EEXIST", `path exists: ${key}`);
    if (!recursive) {
      this.ensureParent(key);
      this.dirs.add(key);
      return;
    }
    const parts = key.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current += `/${part}`;
      if (this.files.has(current)) throw new DiskError("ENOTDIR", `not a directory: ${current}`);
      this.dirs.add(current);
    }
  }

  unlink(path: string): void {
    const key = this.normalize(path);
    if (this.dirs.has(key)) throw new DiskError("EISDIR", `is a directory: ${key}`);
    if (this.files.delete(key)) {
      this.shadowed.add(key);
      return;
    }
    if (!this.shadowed.has(key) && this.realStats(key)) {
      // Hide the real file from the simulation without touching the host disk.
      this.shadowed.add(key);
      return;
    }
    throw new DiskError("ENOENT", `no such file: ${key}`);
  }

  rename(from: string, to: string): void {
    const src = this.normalize(from);
    const dst = this.normalize(to);
    const file = this.files.get(src) ?? this.materialize(src);
    if (!file) throw new DiskError("ENOENT", `no such file: ${src}`);
    this.ensureParent(dst);
    this.files.delete(src);
    this.shadowed.add(src);
    this.files.set(dst, file);
    this.shadowed.delete(dst);
  }

  readFile(path: string): Buffer {
    const key = this.normalize(path);
    const file = this.files.get(key) ?? this.materialize(key);
    if (!file) throw new DiskError("ENOENT", `no such file: ${key}`);
    return Buffer.from(file.data);
  }

  writeFile(path: string, data: Buffer, now: number): void {
    const key = this.normalize(path);
    this.ensureParent(key);
    const existing = this.files.get(key);
    if (existing) {
      existing.data = Buffer.from(data);
      existing.mtimeMs = now;
    } else {
      this.files.set(key, { data: Buffer.from(data), durable: Buffer.alloc(0), mtimeMs: now });
    }
  }

  appendFile(path: string, data: Buffer, now: number): void {
    const key = this.normalize(path);
    this.ensureParent(key);
    const existing = this.files.get(key) ?? this.materialize(key);
    if (existing) {
      existing.data = Buffer.concat([existing.data, data]);
      existing.mtimeMs = now;
    } else {
      this.files.set(key, { data: Buffer.from(data), durable: Buffer.alloc(0), mtimeMs: now });
    }
  }

  exists(path: string): boolean {
    const key = this.normalize(path);
    if (this.files.has(key) || this.dirs.has(key)) return true;
    return Boolean(this.realStats(key));
  }

  /** Crash: un-synced data is gone and open descriptors die. */
  crash(): void {
    for (const file of this.files.values()) file.data = Buffer.from(file.durable);
    this.handles.clear();
  }

  /** Durable contents, for tests and post-run inspection. */
  durableSnapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [path, file] of this.files) out[this.displayPath(path)] = file.durable.toString("utf8");
    return out;
  }
}
