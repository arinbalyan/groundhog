import { resultOf, send } from "./channel";

/**
 * Record an invariant check. A failed check is reported to the host, which
 * stops the run and keeps the trace for replay and shrinking.
 */
export function check(name: string, condition: boolean, details?: unknown): void {
  resultOf(send({ op: "check", name, ok: Boolean(condition), details }));
}

/**
 * Seeded fault-injection point: true with the configured probability, and
 * always the same answer for the same tag on replay.
 */
export function buggify(tag: string, probability?: number): boolean {
  return resultOf<boolean>(send({ op: "buggify", tag, probability }));
}
