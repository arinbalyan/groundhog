# Protocol

Everything in this document is versioned by `PROTOCOL_VERSION` (control
channel) and `TRACE_VERSION` (trace files) from `packages/protocol`.

## Scenario JSON

```jsonc
{
  "name": "kv-store",
  "description": "optional",
  "seed": 1,
  "maxTimeMs": 20000,          // virtual time budget
  "maxSteps": 200000,          // grant budget
  "cwd": ".",                  // app working dir, relative to the scenario file
  "nodes": [
    {
      "id": "server",          // "{{index}}" is expanded per instance
      "count": 1,
      "command": ["node", "server.js"],
      "env": { "PORT": "4000" },
      "restart": true,         // restart after an injected crash
      "files": { "extra.txt": "per-node contents" }
    }
  ],
  "faults": {
    "buggify": 0.25,
    "crash": 0.1, "crashEveryMs": 1000, "restartDelayMs": 250,
    "networkDrop": 0.02, "networkDuplicate": 0.01, "networkExtraDelayMs": 0,
    "networkLatency": { "minMs": 1, "maxMs": 10 },
    "partition": 0.02, "partitionEveryMs": 2000,
    "diskError": 0.0,
    "diskLatency": { "readMs": 1, "writeMs": 2, "fsyncMs": 5 },
    "ioCostMs": 0             // virtual ms charged per synchronous I/O request
  },
  "files": { "data.log": "" }   // initial virtual files for every node
}
```

Unknown fields are rejected. `faults` and `files` may be omitted; defaults come
from `DEFAULT_FAULTS`.

## Control channel (host ⇄ SDK)

Newline-delimited JSON. The SDK writes requests to fd 4 and reads responses
from fd 3. Each request has a unique numeric `id`; responses echo it.

Requests (`SdkRequest`): `hello`, `gate`, `random`, `randomBytes`,
`timer.set`, `timer.clear`, `net.listen`, `net.connect`, `net.write`,
`net.end`, `net.destroy`, `net.closeServer`, `dns.lookup`, `udp.bind`,
`udp.send`, `udp.close`, `child.run`, `child.spawn`, `child.write`,
`child.end`, `child.kill`, `child.send`, `child.stdout`, `child.stderr`,
`fs`, `log`, `check`, `buggify`, `done`.

Responses (`HostResponse`):

| kind | payload | meaning |
| --- | --- | --- |
| `result` | `{ result, time }` | request succeeded |
| `error` | `{ error: { code, message }, time }` | request failed (ENOENT, ECONNREFUSED, ...) |
| `grant` | `{ event, time }` | the answer to `gate`: one event to dispatch |
| `crash` | `{ reason, time }` | this process is being killed |

`fs` calls carry an `FsCall` (`open`, `read`, `write`, `fsync`, `close`,
`stat`, `lstat`, `fstat`, `symlink`, `readlink`, `realpath`, `truncate`,
`ftruncate`, `readdir`, `mkdir`, `rmdir`, `unlink`, `rename`, `readFile`,
`readFileFd`, `writeFile`, `appendFile`, `exists`) and a `sync` flag. Async
calls complete after a virtual disk latency; the host answers when the
operation completes.

## Events (host → SDK)

Events are stamped with `seq` and virtual `time` and are also delivered on
fd 5. The grant carries the same object.

```ts
type NetSide = "client" | "server";

type SimEvent =
  | { type: "start" }
  | { type: "timer"; timerId: number }
  | { type: "net.accept"; serverHandle: number; connId: number; remoteNode: string; remotePort: number; side: "server" }
  | { type: "net.connected"; connId: number; side: "client" }
  | { type: "net.data"; connId: number; side: NetSide; data: string /* base64 */; streamSeq: number }
  | { type: "net.end"; connId: number; side: NetSide; streamSeq: number }
  | { type: "net.error"; connId: number; side: NetSide; code: string; message: string }
  | { type: "udp.message"; handle: number; remoteNode: string; remotePort: number; data: string /* base64 */ }
  | { type: "child.stdout"; handle: number; data: string /* base64 */ }
  | { type: "child.stderr"; handle: number; data: string /* base64 */ }
  | { type: "child.exit"; handle: number; code: number | null; signal: string | null }
  | { type: "child.message"; handle: number; message: unknown }
  | { type: "child.stdin"; handle: number; data: string /* base64 */ }
  | { type: "child.stdinEnd"; handle: number }
  | { type: "shutdown"; reason: string };
```

`side` names the connection end the event is addressed to. It matters when
both ends run in one process (loopback, e.g. an HTTP test client talking to a
server it started): the SDK keeps one socket per `(connId, side)` instead of
assuming one socket per connection. `net.write`, `net.end` and `net.destroy`
requests carry the same `side`.

Data and end events share one per-direction `streamSeq` space; the SDK buffers
and reorders them, and drops duplicates.

Asynchronous child processes are simulated nodes. `child.spawn` starts one and
returns `{ pid, handle, nodeId }`; stdio and IPC travel as events in both
directions (`child.stdin`/`child.stdinEnd`/`child.message` to the child,
`child.stdout`/`child.stderr`/`child.message` to the parent) and `child.exit`
is delivered after the process exits. Only Node executables are simulated.
The child's own `process.stdout`, `process.stderr`, `process.stdin` and
`process.send` are routed over the same channel, so chunk boundaries are
deterministic.

`udp.bind` returns the bound `port` (0 asks the host for an ephemeral one),
`udp.send` returns the payload `bytes`, and `udp.close` frees the binding.
Datagrams are connectionless: a dropped datagram is lost, never retransmitted,
and a datagram sent to a port with no bound socket is traced as unreachable.

## Trace files (JSONL)

One JSON record per line: exactly one `header`, zero or more `event`, exactly
one `result`.

```ts
interface TraceHeader {
  type: "header"; version: number;
  scenario: Scenario; seed: number;
  faults: Fault[];          // pinned fault schedule
  maxTimeMs: number;
}
interface TraceEvent {
  type: "event"; t: number; seq: number;
  kind: string;             // sched.grant, net.send, disk.write, check, ...
  node?: string;
  data?: Record<string, unknown>;
}
interface TraceResult {
  type: "result";
  status: "passed" | "failed" | "error";
  failure?: { kind: "check" | "exception" | "exit" | "timeout" | "deadlock" | "internal";
              message: string; node?: string; check?: string; time?: number; details?: unknown };
  simTimeMs: number; steps: number;
  hash: string;             // sha256 of canonical JSON of the run inputs and events
}
```

`hash` is computed with `canonicalJson` (sorted keys, undefined dropped), so it
is independent of object key insertion order. Replaying a trace with the same
header must produce the same hash; the CLI reports a divergence otherwise.

Pinned `Fault` entries: `crash`, `restart`, `partition`, `net-drop`,
`net-duplicate`, `net-delay`, `disk-error`, `buggify` (legacy; buggify is now
counter-based and not pinned).
