import { beforeEach, describe, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../channel", () => ({ send, resultOf: (response: { result?: unknown }) => response.result }));

import { installMath } from "./math";

describe("math shim", () => {
  beforeEach(() => send.mockReset());

  it("draws a batch of seeded values from the host", () => {
    send.mockReturnValue({ kind: "result", result: [0.1, 0.2], time: 0 });
    installMath();
    expect(Math.random()).toBe(0.1);
    expect(Math.random()).toBe(0.2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ op: "random", count: 128 });
  });

  it("refills when the batch is exhausted", () => {
    send.mockReturnValueOnce({ kind: "result", result: [0.5], time: 0 });
    send.mockReturnValueOnce({ kind: "result", result: [0.75], time: 0 });
    installMath();
    expect(Math.random()).toBe(0.5);
    expect(Math.random()).toBe(0.75);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
