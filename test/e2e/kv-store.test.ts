import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { runScenario, shrinkFailure } from "@arinbalyan/groundhog-core";
import { parseScenario } from "@arinbalyan/groundhog-protocol";

const scenarioPath = path.resolve("examples/kv-store/scenario.json");
const scenario = parseScenario(JSON.parse(readFileSync(scenarioPath, "utf8")));
scenario.cwd = path.dirname(scenarioPath);

const passingPath = path.resolve("examples/kv-store/scenario.passing.json");
const passing = parseScenario(JSON.parse(readFileSync(passingPath, "utf8")));
passing.cwd = path.dirname(passingPath);

describe("kv-store example", () => {
  it(
    "finds the durability bug and replays it bit-for-bit",
    async () => {
      const sdkRegisterPath = require.resolve("@arinbalyan/groundhog-sdk-node/register");
      const first = await runScenario({ scenario, sdkRegisterPath, seed: 1, quiet: true });
      expect(first.status).toBe("failed");
      expect(first.failure?.check).toBe("acknowledged value survives restart");

      const replay = await runScenario({
        scenario,
        sdkRegisterPath,
        seed: 1,
        faults: first.firedFaults,
        maxTimeMs: scenario.maxTimeMs,
        quiet: true,
      });
      expect(replay.hash).toBe(first.hash);
      expect(replay.failure?.check).toBe(first.failure?.check);
    },
    60_000,
  );

  it(
    "passes the fault-free bounded variant",
    async () => {
      const sdkRegisterPath = require.resolve("@arinbalyan/groundhog-sdk-node/register");
      const result = await runScenario({ scenario: passing, sdkRegisterPath, seed: 1, quiet: true });
      expect(result.status).toBe("passed");
      expect(result.failure).toBeUndefined();
    },
    60_000,
  );

  it(
    "shrinks the failure while keeping the same signature",
    async () => {
      const sdkRegisterPath = require.resolve("@arinbalyan/groundhog-sdk-node/register");
      const first = await runScenario({ scenario, sdkRegisterPath, seed: 1, quiet: true });
      expect(first.status).toBe("failed");
      const shrunk = await shrinkFailure({
        scenario,
        sdkRegisterPath,
        seed: 1,
        faults: first.firedFaults,
        maxTimeMs: scenario.maxTimeMs,
        maxRuns: 8,
        quiet: true,
      });
      expect(shrunk.runs).toBeLessThanOrEqual(8);
      expect(shrunk.faults.length).toBeLessThan(first.firedFaults.length);
      expect(shrunk.maxTimeMs).toBeLessThanOrEqual(scenario.maxTimeMs);
    },
    120_000,
  );
});
