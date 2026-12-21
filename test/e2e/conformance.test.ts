import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { runScenario } from "@arinbalyan/groundhog-core";
import { parseScenario, type Scenario } from "@arinbalyan/groundhog-protocol";

const sdkRegisterPath = require.resolve("@arinbalyan/groundhog-sdk-node/register");

async function expectDeterministic(scenario: Scenario): Promise<void> {
  const first = await runScenario({ scenario, sdkRegisterPath, seed: 1, quiet: true });
  expect(first.failure).toBeUndefined();
  expect(first.status).toBe("passed");

  const second = await runScenario({ scenario, sdkRegisterPath, seed: 1, quiet: true });
  expect(second.hash).toBe(first.hash);

  const replay = await runScenario({
    scenario,
    sdkRegisterPath,
    seed: 1,
    faults: first.firedFaults,
    maxTimeMs: scenario.maxTimeMs,
    quiet: true,
  });
  expect(replay.hash).toBe(first.hash);
}

describe("conformance fixtures", () => {
  it(
    "runs an HTTP server and client over the simulated network deterministically",
    async () => {
      const cwd = path.resolve("test/fixtures/http");
      const scenario = parseScenario({
        name: "http-conformance",
        seed: 1,
        maxTimeMs: 10_000,
        cwd,
        nodes: [
          { id: "server", command: ["node", "server.js"], env: { PORT: "4100" } },
          { id: "client", command: ["node", "client.js"], env: { PORT: "4100", HOST: "server" } },
        ],
        faults: { networkLatency: { minMs: 1, maxMs: 4 } },
      });
      await expectDeterministic(scenario);
    },
    120_000,
  );

  it(
    "resolves loopback to the calling node over HTTP",
    async () => {
      const cwd = path.resolve("test/fixtures/http");
      const scenario = parseScenario({
        name: "http-loopback",
        seed: 1,
        maxTimeMs: 10_000,
        cwd,
        nodes: [{ id: "app", command: ["node", "loopback.js"] }],
      });
      await expectDeterministic(scenario);
    },
    120_000,
  );

  it(
    "exchanges UDP datagrams through the simulated network deterministically",
    async () => {
      const cwd = path.resolve("test/fixtures/udp");
      const scenario = parseScenario({
        name: "udp-conformance",
        seed: 1,
        maxTimeMs: 2_000,
        cwd,
        nodes: [
          { id: "server", command: ["node", "server.js"] },
          { id: "client", command: ["node", "client.js"] },
        ],
        faults: { networkLatency: { minMs: 1, maxMs: 3 } },
      });
      await expectDeterministic(scenario);
    },
    120_000,
  );

  it(
    "runs Node child processes synchronously and deterministically",
    async () => {
      const cwd = path.resolve("test/fixtures/child");
      const scenario = parseScenario({
        name: "child-conformance",
        seed: 1,
        maxTimeMs: 10_000,
        cwd,
        nodes: [{ id: "app", command: ["node", "app.js"] }],
      });
      await expectDeterministic(scenario);
    },
    120_000,
  );

  it(
    "runs an HTTP/2 client and server over the simulated network deterministically",
    async () => {
      const cwd = path.resolve("test/fixtures/http2");
      const scenario = parseScenario({
        name: "http2-conformance",
        seed: 1,
        maxTimeMs: 10_000,
        cwd,
        nodes: [
          { id: "server", command: ["node", "server.js"] },
          { id: "client", command: ["node", "client.js"] },
        ],
        faults: { networkLatency: { minMs: 1, maxMs: 4 } },
      });
      await expectDeterministic(scenario);
    },
    120_000,
  );

  it(
    "runs fetch against a simulated HTTP server deterministically",
    async () => {
      const cwd = path.resolve("test/fixtures/fetch");
      const scenario = parseScenario({
        name: "fetch-conformance",
        seed: 1,
        maxTimeMs: 10_000,
        cwd,
        nodes: [
          { id: "server", command: ["node", "server.js"] },
          { id: "client", command: ["node", "client.js"] },
        ],
        faults: { networkLatency: { minMs: 1, maxMs: 4 } },
      });
      await expectDeterministic(scenario);
    },
    120_000,
  );

  it(
    "delivers fs.watch change events deterministically",
    async () => {
      const cwd = path.resolve("test/fixtures/watch");
      const scenario = parseScenario({
        name: "watch-conformance",
        seed: 1,
        maxTimeMs: 5_000,
        cwd,
        nodes: [{ id: "app", command: ["node", "app.js"] }],
      });
      await expectDeterministic(scenario);
    },
    120_000,
  );

  it(
    "runs asynchronous child processes, stdio and IPC deterministically",
    async () => {
      const cwd = path.resolve("test/fixtures/child-async");
      const scenario = parseScenario({
        name: "child-async-conformance",
        seed: 1,
        maxTimeMs: 5_000,
        cwd,
        nodes: [{ id: "app", command: ["node", "parent.js"] }],
        faults: { crash: 0, partition: 0, networkDrop: 0, networkDuplicate: 0, buggify: 0 },
      });
      await expectDeterministic(scenario);
    },
    120_000,
  );

  it(
    "runs fs streams, cp, rm and dirents on the virtual disk deterministically",
    async () => {
      const cwd = path.resolve("test/fixtures/fs");
      const scenario = parseScenario({
        name: "fs-conformance",
        seed: 1,
        maxTimeMs: 10_000,
        cwd,
        nodes: [{ id: "app", command: ["node", "app.js"] }],
        faults: { diskLatency: { readMs: 1, writeMs: 2, fsyncMs: 5 } },
      });
      await expectDeterministic(scenario);
    },
    120_000,
  );
});
