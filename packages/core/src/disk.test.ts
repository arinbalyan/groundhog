import { describe, expect, it } from "vitest";
import { DiskError, VirtualDisk } from "./disk";

function disk(files: Record<string, string> = {}): VirtualDisk {
  return new VirtualDisk(files, "/sim");
}

describe("VirtualDisk", () => {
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
});
