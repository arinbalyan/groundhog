import { readFileSync } from "node:fs";
import { runScenario } from "@arinbalyan/groundhog-core";
import { failureSignature, parseTrace, type TraceFile } from "@arinbalyan/groundhog-protocol";
import { resolveSdkRegister } from "../sdk";
import { parseArgs, UsageError } from "../util";

export async function replayCommand(args: string[]): Promise<number> {
  const parsed = parseArgs(args);
  const file = parsed.positional[0];
  if (!file) throw new UsageError("replay requires a trace file");
  let trace: TraceFile;
  try {
    trace = parseTrace(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`cannot read trace ${file}: ${(error as Error).message}`);
  }
  const result = await runScenario({
    scenario: trace.header.scenario,
    sdkRegisterPath: resolveSdkRegister(process.cwd()),
    seed: trace.header.seed,
    faults: trace.header.faults,
    maxTimeMs: trace.header.maxTimeMs,
    quiet: true,
  });
  const original = trace.result;
  const same =
    result.status === original.status && failureSignature(result.failure) === failureSignature(original.failure);
  console.log(`replay ${file}`);
  console.log(`original: ${original.status}${original.failure ? ` ${original.failure.message}` : ""}`);
  console.log(`replayed: ${result.status}${result.failure ? ` ${result.failure.message}` : ""}`);
  if (!same) {
    console.log("NOT reproduced: the replay diverged from the recorded result");
    return 2;
  }
  console.log("reproduced");
  return result.status === "passed" ? 0 : 1;
}
