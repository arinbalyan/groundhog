import * as net from "node:net";
import { PROTOCOL_VERSION } from "@arinbalyan/groundhog-protocol";
import { buggify, check } from "./api";
import { grantOf, resultOf, send } from "./channel";
import { install } from "./install";
import { dispatchEvent, hasPendingWork, runtime, setPendingWorkListener } from "./state";

/**
 * Preloaded with `node --require @arinbalyan/groundhog-sdk-node/register`.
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

// The application-facing API. `check` and `buggify` already talk to the host;
// `log` goes through the same control channel as console output.
(globalThis as Record<string, unknown>).groundhog = {
  check,
  buggify,
  log: (message: string) => resultOf(send({ op: "log", level: "log", message: String(message) })),
  nodeId: hello.nodeId,
};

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
  // Draining must not keep the process alive: grants carry the events, and
  // natural exit has to remain possible once the app is done.
  events.unref();
  events.resume();
} catch {
  // Event pipe is optional for control flow.
}

install();

// Consume the initial "start" grant: from here on the app's own code runs.
grantOf(send({ op: "gate" }));

let scheduled = false;

/**
 * Pump one host event. The immediate is ref'd, so it keeps the process alive
 * exactly while the app has simulated pending work; when there is none we stop
 * scheduling and let Node decide when the app is really done (real handles may
 * still exist, and process.exitCode must be observed).
 */
function loop(): void {
  if (scheduled) return;
  scheduled = true;
  realSetImmediate(() => {
    scheduled = false;
    if (!hasPendingWork()) return;
    // Queue behind any tick/microtask work the previous dispatch produced,
    // then block on the control channel from a fresh macrotask.
    process.nextTick(() => {
      realSetImmediate(() => {
        const event = grantOf(send({ op: "gate" }));
        dispatchEvent(event);
        loop();
      });
    });
  });
}

setPendingWorkListener(loop);
loop();
