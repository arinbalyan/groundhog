import { resultOf, send } from "../channel";
import { onEvent, release, retain } from "../state";

interface TimerEntry {
  callback: (...args: never[]) => void;
  args: unknown[];
  repeat: boolean;
  /** Whether this handle keeps the process alive (Node's ref/unref). */
  ref: boolean;
}

const timers = new Map<number, TimerEntry>();
let nextTimerId = 1;

function timeoutObject(id: number): NodeJS.Timeout {
  const object = {
    id,
    ref() {
      const entry = timers.get(id);
      if (entry && !entry.ref) {
        entry.ref = true;
        retain();
      }
      return object;
    },
    unref() {
      const entry = timers.get(id);
      if (entry && entry.ref) {
        entry.ref = false;
        release();
      }
      return object;
    },
    hasRef() {
      return timers.get(id)?.ref ?? false;
    },
    refresh() {
      return object;
    },
    [Symbol.toPrimitive]() {
      return id;
    },
  };
  return object as unknown as NodeJS.Timeout;
}

function schedule(callback: (...args: never[]) => void, delayMs: number, repeat: boolean, args: unknown[]): NodeJS.Timeout {
  if (typeof callback !== "function") throw new TypeError("callback must be a function");
  const id = nextTimerId++;
  timers.set(id, { callback, args, repeat, ref: true });
  retain();
  resultOf(send({ op: "timer.set", timerId: id, delayMs: Math.max(0, Number(delayMs) || 0), repeat }));
  return timeoutObject(id);
}

function clearTimer(handle: number | NodeJS.Timeout | undefined): void {
  const id = typeof handle === "number" ? handle : (handle as { id?: number } | undefined)?.id;
  if (typeof id !== "number") return;
  const entry = timers.get(id);
  if (!entry) return;
  timers.delete(id);
  if (entry.ref) release();
  resultOf(send({ op: "timer.clear", timerId: id }));
}

export function installTimers(): void {
  const global = globalThis as Record<string, unknown>;
  global.setTimeout = ((callback: (...args: never[]) => void, delay?: number, ...args: unknown[]) =>
    schedule(callback, delay ?? 0, false, args)) as unknown as typeof setTimeout;
  global.clearTimeout = clearTimer as unknown as typeof clearTimeout;
  global.setInterval = ((callback: (...args: never[]) => void, delay?: number, ...args: unknown[]) =>
    schedule(callback, delay ?? 0, true, args)) as unknown as typeof setInterval;
  global.clearInterval = clearTimer as unknown as typeof clearInterval;
  global.setImmediate = ((callback: (...args: never[]) => void, ...args: unknown[]) =>
    schedule(callback, 0, false, args)) as unknown as typeof setImmediate;
  global.clearImmediate = clearTimer as unknown as typeof clearImmediate;

  onEvent("timer", (event) => {
    const entry = timers.get(event.timerId);
    if (!entry) return;
    if (!entry.repeat) {
      timers.delete(event.timerId);
      if (entry.ref) release();
    }
    entry.callback(...(entry.args as never[]));
  });
}
