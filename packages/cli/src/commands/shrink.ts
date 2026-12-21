import { readFileSync, writeFileSync } from "node:fs";
import { shrinkFailure } from "@arinbalyan/groundhog-core";
import { parseTrace } from "@arinbalyan/groundhog-protocol";
import { resolveSdkRegister } from "../sdk";
import { numberFlag, parseArgs, UsageError } from "../util";
import { writeTraceFile } from "./run";

export async function shrinkCommand(args: string[]): Promise<number> {
  const parsed = parseArgs(args);
  const file = parsed.positional[0];
  if (!file) throw new UsageError("shrink requires a trace file");
  const trace = parseTrace(readFileSync(file, "utf8"));
  if (trace.result.status === "passed" || !trace.result.failure) {
    throw new UsageError(`trace ${file} did not record a failure; nothing to shrink`);
  }
  const shrunk = await shrinkFailure({
    scenario: trace.header.scenario,
    sdkRegisterPath: resolveSdkRegister(process.cwd()),
    seed: trace.header.seed,
    faults: trace.header.faults,
    maxTimeMs: trace.header.maxTimeMs,
    maxRuns: numberFlag(parsed.flags, "max-runs"),
    quiet: true,
    log: parsed.flags.quiet === true ? undefined : (line) => console.log(line),
  });
  const base = file.replace(/\.jsonl$/, "");
  const tracePath = `${base}.min.jsonl`;
  writeTraceFile(shrunk.result.trace, tracePath);
  const scenarioPath = `${base}.min.scenario.json`;
  writeFileSync(
    scenarioPath,
    `${JSON.stringify({ scenario: trace.header.scenario, seed: trace.header.seed, faults: shrunk.faults, maxTimeMs: shrunk.maxTimeMs }, null, 2)}\n`,
    "utf8",
  );
  console.log(
    `faults ${trace.header.faults.length} -> ${shrunk.faults.length}, ` +
      `time ${trace.header.maxTimeMs} -> ${shrunk.maxTimeMs} ms, ${shrunk.runs} run(s)`,
  );
  console.log(`failure: ${shrunk.result.failure?.message ?? "unknown"}`);
  console.log(`minimized trace: ${tracePath}`);
  console.log(`minimized scenario: ${scenarioPath}`);
  return 0;
}
