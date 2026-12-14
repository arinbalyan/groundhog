import { exitProcess, resultOf, send, virtualNow } from "../channel";

/** Deterministic wall clock: virtual time since a fixed epoch. */
const EPOCH_MS = Date.UTC(2020, 0, 1);

export function installProcess(): void {
  const proc = process as unknown as Record<string, unknown>;
  proc.exit = ((code?: number) => {
    const exitCode = typeof code === "number" ? code : Number(process.exitCode ?? 0);
    try {
      resultOf(send({ op: "done", code: exitCode }));
    } catch {
      // the host may already be gone; still terminate.
    }
    exitProcess(exitCode);
  }) as unknown as typeof process.exit;

  Date.now = () => EPOCH_MS + virtualNow();
  proc.uptime = (() => virtualNow() / 1000) as unknown as typeof process.uptime;
  proc.hrtime = (() => {
    const ms = virtualNow();
    return [Math.floor(ms / 1000), Math.round((ms % 1000) * 1e6)] as [number, number];
  }) as unknown as typeof process.hrtime;
  (proc.hrtime as unknown as Record<string, unknown>).bigint = () => BigInt(Math.round(virtualNow() * 1e6));

  const performance = globalThis.performance as unknown as Record<string, unknown> | undefined;
  if (performance) {
    try {
      performance.now = (() => virtualNow()) as unknown as typeof globalThis.performance.now;
    } catch {
      // read-only on some runtimes
    }
  }
}
