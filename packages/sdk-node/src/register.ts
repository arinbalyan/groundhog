import * as net from "node:net";
import { PROTOCOL_VERSION } from "@groundhog/protocol";
import { exitProcess, grantOf, resultOf, send } from "./channel";
import { install } from "./install";
import { dispatchEvent, hasPendingWork, runtime } from "./state";

/**
 * Preloaded with `node --require @groundhog/sdk-node/register`.
 *
 * Handshake, then drive the app from the host's event grants. Between grants
 * the app's own callbacks, timers and I/O completions run; every shim talks to
 * the host over the synchronous control channel.
 */

// Captured before install() replaces the global with a simulated timer.
const realSetImmediate = globalThis.setImmediate.bind(globalThis);

interface HelloInfo {
  nodeId: string;
  seed: number;
  appRoot: string;
  protocol: number;
}

const hello = resultOf<HelloInfo>(
  send({
    op: "hello",
    version: PROTOCOL_VERSION,
    nodeId: process.env.GROUNDHOG_NODE_ID ?? "",
    pid: process.pid,
    argv: process.argv.slice(2),
  }),
);
runtime.nodeId = hello.nodeId;
runtime.seed = hello.seed;
runtime.appRoot = hello.appRoot;

// The grant already carries each event; drain the event pipe so the host never
// blocks on a full pipe.
try {
  const events = new net.Socket({
    fd: Number(process.env.GROUNDHOG_EVT ?? 5),
    readable: true,
    writable: false,
  });
  events.on("error", () => {
    // The host closes the pipe when the run ends.
  });
  events.resume();
} catch {
  // Event pipe is optional for control flow.
}

install();

// Consume the initial "start" grant: from here on the app's own code runs.
grantOf(send({ op: "gate" }));

function finish(): void {
  const code = typeof process.exitCode === "number" ? process.exitCode : 0;
  try {
    resultOf(send({ op: "done", code }));
  } catch {
    // host may already be shutting down
  }
  exitProcess(code);
}

function loop(): void {
  realSetImmediate(() => {
    if (!hasPendingWork()) {
      finish();
      return;
    }
    const event = grantOf(send({ op: "gate" }));
    dispatchEvent(event);
    loop();
  });
}

loop();
