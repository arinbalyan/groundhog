import childProcess = require("node:child_process");
import cluster = require("node:cluster");
import dgram = require("node:dgram");
import fs = require("node:fs");
import http2 = require("node:http2");
import tls = require("node:tls");
import workerThreads = require("node:worker_threads");

/** Raised when an app reaches for an API Groundhog cannot simulate. */
export class UnsupportedApiError extends Error {
  readonly code = "GROUNDHOG_UNSUPPORTED";

  constructor(readonly api: string) {
    super(
      `${api} is not simulated by Groundhog: it would escape the virtual world. ` +
        `Use the simulated APIs (fs, net, dns, timers) or see docs/shim-inventory.md.`,
    );
    this.name = "UnsupportedApiError";
  }
}

function block(target: object, names: string[], prefix: string): void {
  const module = target as Record<string, unknown>;
  for (const name of names) {
    module[name] = function (): never {
      throw new UnsupportedApiError(`${prefix}.${name}`);
    };
  }
}

/**
 * Fail loudly instead of silently escaping the simulation. Without this, a
 * spawned child or a real HTTP request keeps running outside the host's
 * control and runs can hang or become nondeterministic.
 */
export function installUnsupported(): void {
  block(
    childProcess,
    ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"],
    "child_process",
  );
  block(workerThreads, ["Worker"], "worker_threads");
  block(cluster, ["fork", "setupPrimary", "setupMaster"], "cluster");
  block(
    fs,
    [
      "watch",
      "watchFile",
      "unwatchFile",
      "chmod",
      "chown",
      "fchmod",
      "fchown",
      "lchmod",
      "lchown",
      "utimes",
      "futimes",
      "lutimes",
      "link",
      "linkSync",
      "readv",
      "readvSync",
      "writev",
      "writevSync",
      "opendir",
      "opendirSync",
      "statfs",
      "statfsSync",
      "openAsBlob",
      "glob",
    ],
    "fs",
  );
  block(
    fs.promises,
    [
      "watch",
      "chmod",
      "chown",
      "lchmod",
      "lchown",
      "utimes",
      "lutimes",
      "link",
      "readv",
      "writev",
      "opendir",
      "statfs",
      "glob",
    ],
    "fs.promises",
  );
  block(http2, ["connect", "createServer"], "http2");
  block(dgram, ["createSocket"], "dgram");
  block(tls, ["connect", "createServer"], "tls");

  if (typeof globalThis.fetch === "function") {
    globalThis.fetch = (async () => {
      throw new UnsupportedApiError("fetch");
    }) as typeof fetch;
  }
}
