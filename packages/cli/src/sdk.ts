import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { parseScenario, type Scenario } from "@arinbalyan/groundhog-protocol";

/** Absolute path to the SDK preload entry used by spawned app processes. */
export function resolveSdkRegister(cwd: string): string {
  const fromCwd = createRequire(path.join(cwd, "__groundhog__.js"));
  try {
    return fromCwd.resolve("@arinbalyan/groundhog-sdk-node/register");
  } catch {
    // fall through to the CLI's own dependency and then the workspace layout
  }
  try {
    return require.resolve("@arinbalyan/groundhog-sdk-node/register");
  } catch {
    // running from source without an install
  }
  const workspace = path.resolve(__dirname, "../../sdk-node/register.js");
  if (existsSync(workspace)) return workspace;
  throw new Error("cannot locate @arinbalyan/groundhog-sdk-node/register; run npm install in the Groundhog repo");
}

/**
 * Load and validate a scenario file. Relative `cwd` entries are resolved
 * against the scenario file's directory so scenarios are portable.
 */
export function loadScenario(file: string): Scenario {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`cannot read scenario ${file}: ${(error as Error).message}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`scenario ${file} is not valid JSON: ${(error as Error).message}`);
  }
  const scenario = parseScenario(value);
  if (scenario.cwd && !path.isAbsolute(scenario.cwd)) {
    scenario.cwd = path.resolve(path.dirname(path.resolve(file)), scenario.cwd);
  }
  return scenario;
}
