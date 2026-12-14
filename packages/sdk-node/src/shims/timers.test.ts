import { beforeEach, describe, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../channel", () => ({ send, resultOf: (response: { result?: unknown }) => response.result }));

async function setup() {
  vi.resetModules();
  const state = await import("../state");
  const timers = await import("./timers");
  timers.installTimers();
  return { state };
}

describe("timers shim", () => {
  beforeEach(() => {
    send.mockReset();
    send.mockReturnValue({ kind: "result", result: null, time: 0 });
  });

  it("schedules a timeout and keeps the node alive", async () => {
    const { state } = await setup();
    const callback = vi.fn();
    setTimeout(callback, 10, "arg");
    expect(send).toHaveBeenCalledWith({ op: "timer.set", timerId: 1, delayMs: 10, repeat: false });
    expect(state.hasPendingWork()).toBe(true);
  });

  it("dispatches the callback and releases the handle", async () => {
    const { state } = await setup();
    const callback = vi.fn();
    setTimeout(callback, 10, "arg");
    state.dispatchEvent({ seq: 1, time: 10, type: "timer", timerId: 1 });
    expect(callback).toHaveBeenCalledWith("arg");
    expect(state.hasPendingWork()).toBe(false);
  });

  it("clears a pending timer", async () => {
    const { state } = await setup();
    const handle = setTimeout(() => undefined, 10);
    clearTimeout(handle);
    expect(send).toHaveBeenCalledWith({ op: "timer.clear", timerId: 1 });
    expect(state.hasPendingWork()).toBe(false);
  });

  it("repeats intervals until cleared", async () => {
    const { state } = await setup();
    const callback = vi.fn();
    const handle = setInterval(callback, 5);
    state.dispatchEvent({ seq: 1, time: 5, type: "timer", timerId: 1 });
    state.dispatchEvent({ seq: 2, time: 10, type: "timer", timerId: 1 });
    expect(callback).toHaveBeenCalledTimes(2);
    expect(state.hasPendingWork()).toBe(true);
    clearInterval(handle);
    expect(state.hasPendingWork()).toBe(false);
  });
});
