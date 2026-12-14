import { describe, expect, it } from "vitest";
import { FailureGroups } from "./fuzz-groups";

describe("FailureGroups", () => {
  it("groups repeated signatures and keeps the first trace", () => {
    const groups = new FailureGroups<string>();
    expect(groups.add("check:a", 1, "seed-1.jsonl", "first").isNew).toBe(true);
    expect(groups.add("check:a", 2, "seed-2.jsonl", "second").isNew).toBe(false);
    expect(groups.add("exit:1", 3, "seed-3.jsonl", "third").isNew).toBe(true);
    expect(groups.size).toBe(2);
    const [check, exit] = groups.values();
    expect(check).toMatchObject({ signature: "check:a", seed: 1, count: 2, tracePath: "seed-1.jsonl", result: "first" });
    expect(exit).toMatchObject({ signature: "exit:1", seed: 3, count: 1 });
  });

  it("preserves first-seen order", () => {
    const groups = new FailureGroups<number>();
    groups.add("b", 1, "b1", 1);
    groups.add("a", 2, "a2", 2);
    groups.add("b", 3, "b3", 3);
    expect(groups.values().map((group) => group.signature)).toEqual(["b", "a"]);
  });
});
