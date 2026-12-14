import { describe, expect, it } from "vitest";
import { BinaryHeap } from "./heap";

describe("BinaryHeap", () => {
  it("pops in priority order", () => {
    const heap = new BinaryHeap<number>((a, b) => a - b);
    for (const value of [5, 1, 9, 3, 7, 2]) heap.push(value);
    const out: number[] = [];
    while (!heap.isEmpty()) out.push(heap.pop() as number);
    expect(out).toEqual([1, 2, 3, 5, 7, 9]);
  });

  it("peeks the minimum without removing it", () => {
    const heap = new BinaryHeap<number>((a, b) => a - b);
    heap.push(4);
    heap.push(2);
    expect(heap.peek()).toBe(2);
    expect(heap.size).toBe(2);
  });

  it("breaks ties with the comparator", () => {
    const heap = new BinaryHeap<{ time: number; seq: number }>((a, b) => a.time - b.time || a.seq - b.seq);
    heap.push({ time: 1, seq: 2 });
    heap.push({ time: 1, seq: 1 });
    heap.push({ time: 0, seq: 9 });
    expect(heap.pop()).toEqual({ time: 0, seq: 9 });
    expect(heap.pop()).toEqual({ time: 1, seq: 1 });
  });

  it("handles an empty heap", () => {
    const heap = new BinaryHeap<number>((a, b) => a - b);
    expect(heap.isEmpty()).toBe(true);
    expect(heap.pop()).toBeUndefined();
    expect(heap.peek()).toBeUndefined();
  });
});
