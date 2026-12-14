import { describe, expect, it } from "vitest";
import { Prng } from "./prng";

describe("Prng", () => {
  it("is deterministic for the same seed", () => {
    const a = new Prng(42);
    const b = new Prng(42);
    for (let i = 0; i < 100; i++) expect(a.nextUint32()).toBe(b.nextUint32());
  });

  it("produces different streams for different seeds", () => {
    const a = new Prng(1);
    const b = new Prng(2);
    const left = Array.from({ length: 8 }, () => a.nextUint32());
    const right = Array.from({ length: 8 }, () => b.nextUint32());
    expect(left).not.toEqual(right);
  });

  it("forks named streams deterministically and independently", () => {
    const root = new Prng(7);
    const first = root.fork("net").nextUint32();
    const rootAgain = new Prng(7);
    const second = rootAgain.fork("net").nextUint32();
    const other = new Prng(7).fork("disk").nextUint32();
    expect(first).toBe(second);
    expect(other).not.toBe(first);
  });

  it("keeps ints in range", () => {
    const prng = new Prng(3);
    for (let i = 0; i < 500; i++) {
      const value = prng.int(10);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(10);
    }
  });

  it("shuffles without losing elements", () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const shuffled = new Prng(9).shuffle([...input]);
    expect([...shuffled].sort((a, b) => a - b)).toEqual(input);
    expect(new Prng(9).shuffle([...input])).toEqual(shuffled);
  });

  it("returns floats in [0, 1)", () => {
    const prng = new Prng(11);
    for (let i = 0; i < 500; i++) {
      const value = prng.nextFloat();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});
