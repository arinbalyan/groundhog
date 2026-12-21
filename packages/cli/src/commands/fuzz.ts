import * as path from "node:path";
import { runScenario, shrinkFailure, type RunResult } from "@arinbalyan/groundhog-core";
import { failureSignature, type TraceFile } from "@arinbalyan/groundhog-protocol";
import { loadScenario, resolveSdkRegister } from "../sdk";
import { FailureGroups } from "../fuzz-groups";
import { numberFlag, parseArgs, stringFlag, UsageError } from "../util";
import { safeName, writeTraceFile } from "./run";

/**
 * Sweep seeds and group failures by signature. The first trace of each
 * signature is kept; later seeds only increment the count.
 */
export async function fuzzCommand(args: string[]): Promise<number> {
  const parsed = parseArgs(args);
  const scenarioFile = stringFlag(parsed.flags, "scenario");
  if (!scenarioFile) throw new UsageError("fuzz requires --scenario <file>");
  const scenario = loadScenario(scenarioFile);
  const sdkRegisterPath = resolveSdkRegister(process.cwd());
  const startSeed = numberFlag(parsed.flags, "start-seed") ?? scenario.seed;
  const seedCount = numberFlag(parsed.flags, "seeds") ?? 50;
  const requestedMax = numberFlag(parsed.flags, "max-failures") ?? Infinity;
  const maxFailures = requestedMax > 0 ? requestedMax : Infinity;
  const maxTimeMs = numberFlag(parsed.flags, "max-time");
  const shouldShrink = parsed.flags.shrink === true;
  const quiet = parsed.flags.quiet === true;
  const groups = new FailureGroups<RunResult>();
  let attempted = 0;
  let passed = 0;

  for (let offset = 0; offset < seedCount; offset++) {
    const seed = startSeed + offset;
    attempted++;
    const tracePath = path.resolve(".groundhog", "fuzz", `${safeName(scenario.name)}-${seed}.jsonl`);
    const result = await runScenario({
      scenario,
      sdkRegisterPath,
      seed,
      maxTimeMs,
      tracePath,
      quiet: true,
    });
    if (result.status === "passed") {
      passed++;
      if (!quiet) console.log(`seed ${seed}: passed`);
      continue;
    }
    const signature = failureSignature(result.failure);
    const { group, isNew } = groups.add(signature, seed, tracePath, result);
    if (!isNew) {
      if (!quiet) console.log(`seed ${seed}: ${signature} (known)`);
      continue;
    }
    if (!quiet) console.log(`seed ${seed}: NEW ${signature} -> ${group.tracePath}`);
    if (groups.size >= maxFailures) break;
  }

  if (shouldShrink) {
    for (const group of groups.values()) {
      const shrunk = await shrinkFailure({
        scenario,
        sdkRegisterPath,
        seed: group.seed,
        faults: group.result.firedFaults,
        maxTimeMs: maxTimeMs ?? scenario.maxTimeMs,
        log: quiet ? undefined : (line) => console.log(`  ${line}`),
      });
      const minTracePath = group.tracePath.replace(/\.jsonl$/, ".min.jsonl");
      const trace: TraceFile = shrunk.result.trace;
      writeTraceFile(trace, minTracePath);
      group.minTracePath = minTracePath;
      if (!quiet) {
        console.log(
          `  shrunk ${group.signature}: ${group.result.firedFaults.length} -> ${shrunk.faults.length} fault(s), ` +
            `${group.result.simTimeMs} -> ${shrunk.result.simTimeMs} ms virtual`,
        );
      }
    }
  }

  const failures = groups.values();
  console.log(
    `fuzz: ${attempted} seed(s), ${passed} passed, ${failures.length} distinct failure(s)` +
      (failures.length > 0 ? `, ${failures.reduce((sum, group) => sum + group.count, 0)} failing run(s)` : ""),
  );
  for (const group of failures) {
    console.log(`  ${group.signature}  seed ${group.seed}  x${group.count}  ${group.minTracePath ?? group.tracePath}`);
  }
  return failures.length > 0 ? 1 : 0;
}
