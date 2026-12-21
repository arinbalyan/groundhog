import { failureSignature, type Fault, type Scenario } from "@arinbalyan/groundhog-protocol";
import { runScenario, type RunResult } from "./host";

export interface ShrinkOptions {
  scenario: Scenario;
  sdkRegisterPath: string;
  seed: number;
  /** The failing fault schedule to minimize. */
  faults: Fault[];
  maxTimeMs?: number;
  quiet?: boolean;
  log?: (line: string) => void;
  wallClockTimeoutMs?: number;
  /** Safety cap on the number of replayed runs. */
  maxRuns?: number;
}

export interface ShrinkResult {
  faults: Fault[];
  maxTimeMs: number;
  result: RunResult;
  runs: number;
  originalSignature: string;
}

/**
 * Delta-debug a failing fault schedule. The failure signature must stay
 * identical at every candidate, so shrinking cannot "find a different bug".
 * Fully deterministic: fixed chunk order, no randomness.
 */
export async function shrinkFailure(options: ShrinkOptions): Promise<ShrinkResult> {
  const maxRuns = options.maxRuns ?? 200;
  let runs = 0;
  const log = options.log ?? (() => undefined);
  const execute = async (faults: Fault[], maxTimeMs: number): Promise<RunResult> => {
    runs++;
    return runScenario({
      scenario: options.scenario,
      sdkRegisterPath: options.sdkRegisterPath,
      seed: options.seed,
      faults,
      maxTimeMs,
      quiet: options.quiet ?? true,
      wallClockTimeoutMs: options.wallClockTimeoutMs,
    });
  };

  let bestMax = options.maxTimeMs ?? options.scenario.maxTimeMs;
  const original = await execute(options.faults, bestMax);
  if (original.status === "passed" || !original.failure) {
    throw new Error("cannot shrink: the supplied fault schedule does not reproduce a failure");
  }
  const signature = failureSignature(original.failure);
  let bestFaults = [...options.faults];
  let bestResult = original;

  const stillFails = async (faults: Fault[], maxTimeMs: number): Promise<RunResult | undefined> => {
    if (runs >= maxRuns) return undefined;
    try {
      const result = await execute(faults, maxTimeMs);
      if (result.status === "passed" || !result.failure) return undefined;
      return failureSignature(result.failure) === signature ? result : undefined;
    } catch {
      return undefined;
    }
  };

  for (let chunk = Math.max(1, Math.floor(bestFaults.length / 2)); chunk >= 1; chunk = Math.floor(chunk / 2)) {
    let index = 0;
    while (index < bestFaults.length) {
      const candidate = [...bestFaults.slice(0, index), ...bestFaults.slice(index + chunk)];
      if (candidate.length === bestFaults.length) {
        index += chunk;
        continue;
      }
      const result = await stillFails(candidate, bestMax);
      if (result) {
        const before = bestFaults.length;
        bestFaults = candidate;
        bestResult = result;
        log(`shrink: dropped ${before - bestFaults.length} fault(s), ${bestFaults.length} remain`);
      } else {
        index += chunk;
      }
    }
  }

  // Minimize the time budget: failure time is a lower bound.
  let lo = Math.max(1, Math.floor(bestResult.simTimeMs) + 1);
  let hi = bestMax;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const result = await stillFails(bestFaults, mid);
    if (result) {
      hi = mid;
      bestResult = result;
    } else {
      lo = mid + 1;
    }
  }

  return { faults: bestFaults, maxTimeMs: lo, result: bestResult, runs, originalSignature: signature };
}
