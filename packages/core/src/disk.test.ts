import { describe, expect, it } from "vitest";
import { DiskError, VirtualDisk } from "./disk";

function disk(files: Record<string, string> = {}): VirtualDisk {
  return new VirtualDisk(files, "/sim");
}

describe("VirtualDisk", () => {
  it("lists a file again after it is deleted and recreated", () => {
    const d = disk({ "/sim/a.log": "old", "/sim/b.log": "b" });
    d.unlink("/sim/a.log");
    expect(d.readdir("/sim")).toEqual(["b.log"]);
    const fd = d.open("/sim/a.log", "w", 0);
    d.write(fd, Buffer.from("new"), null, 0);
    expect(d.readdir("/sim")).toEqual(["a.log", "b.log"]);
  });

  it("lists a directory again after it is removed and recreated", () => {
    const d = disk({ "/sim/d/x.log": "x" });
    d.unlink("/sim/d/x.log");
    d.rmdir("/sim/d");
    expect(d.readdir("/sim")).toEqual([]);
    d.mkdir("/sim/d", false);
    expect(d.readdir("/sim")).toEqual(["d"]);
  });

  it("writes are visible before they are durable", () => {
    const d = disk({ "/sim/data.log": "" });
    const fd = d.open("/sim/data.log", "a", 0);
    d.write(fd, Buffer.from("hello"), null, 0);
    expect(d.readFile("/sim/data.log").toString()).toBe("hello");
    d.crash();
    expect(d.readFile("/sim/data.log").toString()).toBe("");
  });

  it("fsync makes writes durable across a crash", () => {
    const d = disk({ "/sim/data.log": "" });
    const fd = d.open("/sim/data.log", "a", 0);
    d.write(fd, Buffer.from("hello"), null, 0);
    d.fsync(fd);
    d.crash();
    expect(d.readFile("/sim/data.log").toString()).toBe("hello");
  });

  it("crash drops open descriptors", () => {
    const d = disk({ "/sim/data.log": "" });
    const fd = d.open("/sim/data.log", "a", 0);
    d.crash();
    expect(() => d.write(fd, Buffer.from("x"), null, 0)).toThrow(DiskError);
  });

  it("rejects reads of missing files", () => {
    expect(() => disk().readFile("/sim/nope")).toThrow(/no such file/);
  });

  it("unlink removes a file", () => {
    const d = disk({ "/sim/a": "x" });
    d.unlink("/sim/a");
    expect(() => d.readFile("/sim/a")).toThrow(/no such file/);
  });

  it("rename moves contents", () => {
    const d = disk({ "/sim/a": "x" });
    d.rename("/sim/a", "/sim/b");
    expect(d.readFile("/sim/b").toString()).toBe("x");
    expect(() => d.readFile("/sim/a")).toThrow(/no such file/);
  });

  it("readdir lists virtual entries", () => {
    const d = disk({ "/sim/dir/a": "1", "/sim/dir/b": "2" });
    expect(d.readdir("/sim/dir")).toEqual(["a", "b"]);
  });

  it("stat reports file metadata", () => {
    const d = disk({ "/sim/a": "1234" });
    expect(d.stat("/sim/a", 0)).toMatchObject({ size: 4, isFile: true, isDirectory: false });
  });

  it("normalizes relative paths against the root", () => {
    const d = disk();
    expect(d.displayPath("a/b")).toBe("a/b");
    expect(d.displayPath("/sim/a/b")).toBe("a/b");
  });

  it("durableSnapshot exposes only synced contents", () => {
    const d = disk({ "/sim/a": "old" });
    const fd = d.open("/sim/a", "r+", 0);
    d.write(fd, Buffer.from("new"), 0, 0);
    expect(d.durableSnapshot()["a"]).toBe("old");
    d.fsync(fd);
    expect(d.durableSnapshot()["a"]).toBe("new");
  });

  it("resolves symlinks and reports them via lstat", () => {
    const d = disk({ "/sim/target": "hello" });
    d.symlink("target", "/sim/link");
    expect(d.lstat("/sim/link", 0)).toMatchObject({ isSymbolicLink: true, size: 6 });
    expect(d.stat("/sim/link", 0)).toMatchObject({ isFile: true, size: 5, isSymbolicLink: false });
    expect(d.readFile("/sim/link").toString()).toBe("hello");
    expect(d.readlink("/sim/link")).toBe("target");
    expect(d.realpath("/sim/link")).toBe("/sim/target");
    expect(d.lstat("/sim/target", 0).isSymbolicLink).toBe(false);
  });

  it("rejects readlink on a non-link", () => {
    const d = disk({ "/sim/a": "x" });
    expect(() => d.readlink("/sim/a")).toThrow(/not a symbolic link/);
  });

  it("detects symlink loops", () => {
    const d = disk();
    d.symlink("/sim/b", "/sim/a");
    d.symlink("/sim/a", "/sim/b");
    expect(() => d.stat("/sim/a", 0)).toThrow(/too many symbolic links/);
  });

  it("truncates and grows files", () => {
    const d = disk({ "/sim/a": "hello" });
    d.truncate("/sim/a", 2, 0);
    expect(d.readFile("/sim/a").toString()).toBe("he");
    d.truncate("/sim/a", 4, 0);
    expect(d.readFile("/sim/a")).toEqual(Buffer.from([0x68, 0x65, 0, 0]));
  });

  it("ftruncates through an open descriptor", () => {
    const d = disk({ "/sim/a": "hello" });
    const fd = d.open("/sim/a", "r+", 0);
    d.ftruncate(fd, 1, 0);
    expect(d.readFile("/sim/a").toString()).toBe("h");
  });

  it("refuses to writeFile over a directory", () => {
    const d = disk();
    d.mkdir("/sim/dir", false);
    expect(() => d.writeFile("/sim/dir", Buffer.from("x"), 0)).toThrow(/is a directory/);
  });

  it("rmdir removes an empty directory", () => {
    const d = disk();
    d.mkdir("/sim/dir", false);
    d.rmdir("/sim/dir");
    expect(d.exists("/sim/dir")).toBe(false);
  });

  it("rmdir refuses a non-empty directory", () => {
    const d = disk({ "/sim/dir/a": "x" });
    expect(() => d.rmdir("/sim/dir")).toThrow(/not empty/);
  });

  it("rmdir rejects files, missing paths and the root", () => {
    const d = disk({ "/sim/a": "x" });
    expect(() => d.rmdir("/sim/a")).toThrow(/not a directory/);
    expect(() => d.rmdir("/sim/nope")).toThrow(/no such directory/);
    expect(() => d.rmdir("/sim")).toThrow(/root directory/);
  });
});
