import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fuzzCommand } from "./commands/fuzz";
import { replayCommand } from "./commands/replay";
import { runCommand } from "./commands/run";
import { shrinkCommand } from "./commands/shrink";
import { viewCommand } from "./commands/view";
import { UsageError } from "./util";

const USAGE = `groundhog - deterministic simulation testing for Node.js apps

Usage:
  groundhog run --scenario <file> [--seed N] [--seeds N] [--max-time MS] [--trace PATH] [--shrink] [--quiet]
  groundhog fuzz --scenario <file> [--seeds N] [--start-seed N] [--max-failures N] [--shrink] [--quiet]
  groundhog replay <trace.jsonl>
  groundhog shrink <trace.jsonl> [--max-runs N] [--quiet]
  groundhog view <trace.jsonl> [--out FILE]
  groundhog --version

Exit codes: 0 success, 1 a run failed, 2 usage or internal error.`;

function productVersion(): string {
  try {
    const manifest = JSON.parse(readFileSync(path.resolve(__dirname, "..", "package.json"), "utf8")) as { version?: string };
    return manifest.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  try {
    if (command === "--version" || command === "-v" || command === "version") {
      console.log(`groundhog ${productVersion()}`);
      process.exitCode = 0;
      return;
    }
    let code: number;
    switch (command) {
      case "run":
        code = await runCommand(rest);
        break;
      case "fuzz":
        code = await fuzzCommand(rest);
        break;
      case "replay":
        code = await replayCommand(rest);
        break;
      case "shrink":
        code = await shrinkCommand(rest);
        break;
      case "view":
        code = viewCommand(rest);
        break;
      case undefined:
      case "help":
      case "--help":
      case "-h":
        console.log(USAGE);
        code = 0;
        break;
      default:
        throw new UsageError(`unknown command ${command}`);
    }
    process.exitCode = code;
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`groundhog: ${error.message}`);
      console.error(USAGE);
    } else {
      console.error(`groundhog: ${(error as Error).message}`);
    }
    process.exitCode = 2;
  }
}
