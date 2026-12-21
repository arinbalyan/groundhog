import { writeFileSync } from "node:fs";
import * as path from "node:path";
import { runScenario, shrinkFailure, type RunResult, type ShrinkResult } from "@arinbalyan/groundhog-core";
import type { TraceFile } from "@arinbalyan/groundhog-protocol";
import { loadScenario, resolveSdkRegister } from "../sdk";
import { numberFlag, parseArgs, stringFlag, UsageError } from "../util";

export function writeTraceFile(trace: TraceFile, file: string): void {
  const lines = [trace.header, ...trace.events, trace.result].map((record) => JSON.stringify(record));
  writeFileSync(file, `${lines.join("\n")}\n`, "utf8");
}

export function safeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "scenario";
}

function report(seed: number, result: RunResult): void {
  const label = result.status === "passed" ? "passed" : result.status;
  const failure = result.failure ? ` ${result.failure.kind}: ${result.failure.message}` : "";
  console.log(`seed ${seed}: ${label}${failure} (${result.simTimeMs} ms virtual, ${result.steps} steps)`);
}

function printShrink(shrunk: ShrinkResult, original: RunResult): void {
  console.log(
    `shrunk: ${original.firedFaults.length} -> ${shrunk.faults.length} fault(s), ` +
      `${original.simTimeMs} -> ${shrunk.result.simTimeMs} ms virtual, ${shrunk.runs} run(s)`,
  );
  console.log(`minimal failure: ${shrunk.result.failure?.message ?? "unknown"}`);
}

export async function runCommand(args: string[]): Promise<number> {
  const parsed = parseArgs(args);
  const scenarioFile = stringFlag(parsed.flags, "scenario");
  if (!scenarioFile) throw new UsageError("run requires --scenario <file>");
  const scenario = loadScenario(scenarioFile);
  const sdkRegisterPath = resolveSdkRegister(process.cwd());
  const startSeed = numberFlag(parsed.flags, "seed") ?? scenario.seed;
  const count = numberFlag(parsed.flags, "seeds") ?? 1;
  const maxTimeMs = numberFlag(parsed.flags, "max-time");
  const traceFlag = stringFlag(parsed.flags, "trace");
  const quiet = parsed.flags.quiet === true;
  const shouldShrink = parsed.flags.shrink === true;

  for (let offset = 0; offset < count; offset++) {
    const seed = startSeed + offset;
    const tracePath = traceFlag
      ? count > 1
        ? `${traceFlag}.${seed}`
        : traceFlag
      : path.resolve(".groundhog", "traces", `${safeName(scenario.name)}-${seed}.jsonl`);
    const result = await runScenario({
      scenario,
      sdkRegisterPath,
      seed,
      maxTimeMs,
      tracePath,
      quiet,
      log: quiet ? undefined : (line) => console.log(line),
    });
    report(seed, result);
    if (result.status !== "passed") {
      console.log(`trace: ${tracePath}`);
      if (shouldShrink) {
        const shrunk = await shrinkFailure({
          scenario,
          sdkRegisterPath,
          seed,
          faults: result.firedFaults,
          maxTimeMs: maxTimeMs ?? scenario.maxTimeMs,
          log: quiet ? undefined : (line) => console.log(line),
        });
        printShrink(shrunk, result);
        const base = tracePath.replace(/\.jsonl$/, "");
        writeTraceFile(shrunk.result.trace, `${base}.min.jsonl`);
        writeFileSync(
          `${base}.min.scenario.json`,
          `${JSON.stringify({ scenario, seed, faults: shrunk.faults, maxTimeMs: shrunk.maxTimeMs }, null, 2)}\n`,
          "utf8",
        );
        console.log(`minimized trace: ${base}.min.jsonl`);
        console.log(`minimized scenario: ${base}.min.scenario.json`);
      }
      return 1;
    }
  }
  return 0;
}
