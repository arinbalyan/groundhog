# Groundhog product guide

Groundhog is a deterministic simulation testing (DST) harness for unmodified
Node.js applications. It runs your app as a normal `node app.js` process inside
a virtual world - virtual clock, seeded randomness, simulated TCP network and
disk, injected faults - and makes each run a pure function of a scenario, a
seed, a fault schedule and a time budget.

The project is at https://github.com/arinbalyan/groundhog. This is version
0.1.1 (MVP).

## The problem

Node services and distributed systems fail in ways that are rare and hard to
reproduce: a crash after an acknowledgement but before `fsync`, a duplicated
or reordered packet, a restart in the middle of a write, a timeout that only
happens under a specific interleaving. On real machines and real time these
bugs show up once in thousands of runs, and when they do, the evidence is gone.

Groundhog makes the sources of nondeterminism explicit and controllable:

- **Find rare bugs.** Explore many seeds and fault schedules against the same
  app, without changing the app.
- **Replay deterministically.** A failing run is recorded; the trace re-applies
  the pinned fault schedule instead of rolling dice, reproducing the run.
- **Shrink failures.** Reduce a failure to a minimal fault schedule and time
  budget that still produces the *same* failure signature.

## Core concepts

### Scenario

A JSON description of the world: which nodes to start (id, count, command,
environment, restart policy, per-node files), initial virtual files, the seed,
the virtual time budget, the step budget, and fault probabilities. See
[Writing a scenario](#writing-a-scenario) and
[docs/protocol.md](protocol.md).

### Seed

An integer that seeds the PRNG streams. Randomness in the simulated world
(scheduling choices, fault draws, `Math.random`, `crypto` randomness) is derived
from it, so the same seed plus the same scenario gives the same run.

### Virtual world

The environment the app sees instead of the real machine:

- **Clock** - `Date.now`, `performance.now`, `process.hrtime` and
  `process.uptime` read virtual time (fixed epoch plus elapsed milliseconds).
- **Randomness** - `Math.random`, `crypto.randomBytes`, `randomUUID` and
  `getRandomValues` draw from per-node seeded streams.
- **Network** - TCP-like listeners, connections and per-direction streams with
  sequence numbers, latency jitter, drops, duplicates and partitions.
- **Disk** - per-node virtual files with a page cache and durable storage.
  Writes are visible immediately; `fsync` makes them durable; a crash discards
  everything not durable.

The app is a real child process, preloaded with `@arinbalyan/groundhog-sdk-node/register`.
The shim intercepts supported Node APIs and asks the host for answers over a
control channel, so the app keeps ordinary synchronous and asynchronous
semantics while the host stays in control of time.

### Faults

Injected disruptions drawn from seeded streams: crashes, restarts,
partitions, network drops, duplicates and extra delays, disk errors, and
BUGGIFY points. Fault probabilities, timings and latencies are configured per
scenario. Every decision that matters is recorded in the trace header as a
pinned fault schedule, so replay does not depend on the PRNG.

`buggify(tag, p)` is counter-based: call N of a tag gets a value derived from
`(seed, node, tag, N)`. It is reproducible without being part of the pinned
schedule, and shrinking cannot perturb it - which is why seeded bugs hidden
behind BUGGIFY points stay reachable.

### Trace

A JSONL file with exactly one `header` record, zero or more `event` records,
and exactly one `result` record. The header contains the scenario, seed, pinned
faults and time budget; events record scheduling grants, network sends and
deliveries, disk operations, checks, faults and so on; the result contains the
status, failure details, simulated time, step count and a determinism hash.

### Replay

Re-run a recorded trace by re-applying its pinned fault schedule and time
budget. Replay reports the original failure, the replayed failure, and whether
the run reproduced. A different hash means divergence.

### Shrink

Delta-debug the failing trace: remove chunks of the pinned fault list, keep a
candidate only if it still fails with the *same failure signature* (so shrinking
cannot silently switch to a different bug), then binary-search the time budget
down to just above the failure time. The result is a minimized trace plus a
minimized scenario.

## How a run works

1. The CLI loads and validates the scenario and starts the configured nodes as
   child processes with the SDK preload.
2. The host owns a virtual clock, an event heap and a scheduler. It grants
   exactly one event to exactly one process at a time. A process keeps the
   "running" slot until it asks for another event or blocks on a host-completed
   request (such as an async disk operation).
3. The host only chooses the next process at a quiescence barrier - when every
   live process is blocked on it. That makes interleavings independent of real
   process startup speed.
4. Events are ordered by `(virtual time, insertion sequence)`. When no process
   is runnable, the clock jumps to the next event. Timers, network deliveries,
   disk completions and injected faults are all heap events.
5. Faults are drawn from seeded streams and pinned in the trace.
6. On completion the host writes the trace with a hash over the scenario,
   faults and all trace events (canonical JSON, so key insertion order does not
   matter).

Virtual time only advances when the world is idle, so a CPU-bound app that
never waits can finish in 0 virtual ms. Time-based faults (crashes, drop
probabilities) need the app to block on timers, network or async I/O to bite;
fault injection at synchronous I/O boundaries is not implemented.

## Writing a scenario

A scenario is a JSON object. Unknown fields are rejected. `faults` and `files`
may be omitted; defaults come from `DEFAULT_FAULTS`. Paths in `cwd` are relative
to the scenario file.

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
    "diskLatency": { "readMs": 1, "writeMs": 2, "fsyncMs": 5 }
  },
  "files": { "data.log": "" }   // initial virtual files for every node
}
```

Practical tips:

- Give each node a distinct `id`; use `count` and `{{index}}` to run several
  instances of the same program.
- Set `restart: true` for nodes that should come back after an injected crash.
- Use `files` for initial data and per-node overrides.
- Keep `maxTimeMs` and `maxSteps` high enough to reach the interesting failure;
  the shrinker will bring the time budget back down afterwards.
- The example at `examples/kv-store/scenario.json` is a working two-node
  scenario (`server` + `client`) with crash, drop and duplicate faults.

## Running Groundhog

From the repository root after `npm install && npm run build`:

```bash
# one seed
node packages/cli/bin/groundhog.js run --scenario examples/kv-store/scenario.json --seed 1

# many seeds, stopping at the first failure
node packages/cli/bin/groundhog.js run --scenario examples/kv-store/scenario.json --seeds 20

# replay, shrink and view a trace
node packages/cli/bin/groundhog.js replay .groundhog/traces/<trace>.jsonl
node packages/cli/bin/groundhog.js shrink .groundhog/traces/<trace>.jsonl
node packages/cli/bin/groundhog.js view   .groundhog/traces/<trace>.jsonl
```

Full CLI usage:

```text
groundhog run --scenario <file> [--seed N] [--seeds N] [--max-time MS] [--trace PATH] [--shrink] [--quiet]
groundhog replay <trace.jsonl>
groundhog shrink <trace.jsonl> [--max-runs N] [--quiet]
groundhog view <trace.jsonl> [--out FILE]
```

- `run` writes traces to `.groundhog/traces/<scenario>-<seed>.jsonl` by default
  (override with `--trace`). `--shrink` also minimizes a failure immediately.
- `replay` re-executes a recorded trace and reports whether it reproduced.
- `shrink` writes `<trace>.min.jsonl` and `<trace>.min.scenario.json`.
- `view` prints a terminal summary and writes a standalone HTML timeline
  (`<trace>.html` by default, override with `--out`).
- Exit codes: `0` success, `1` a run failed, `2` usage or internal error.

Development commands: `npm test` (unit tests), `npm run test:e2e` (build plus
end-to-end tests), `npm run typecheck`, `npm run lint`.

## Reading a failing trace

A trace is JSONL. The first line is the header, the last is the result, and the
lines in between are events. Abbreviated from a real minimized kv-store trace:

```jsonc
// header
{"type":"header","version":1,"scenario":{ /* full scenario */ },"seed":1,
 "faults":[{"time":1527,"kind":"net-drop","messageId":153,"from":"client","to":"server"}, ...],
 "maxTimeMs":20000}

// event
{"type":"event","t":1203,"seq":42,"kind":"disk.write","node":"server","data":{ /* ... */ }}

// result
{"type":"result","status":"failed",
 "failure":{"kind":"check","message":"check failed: acknowledged value survives restart",
            "node":"client","check":"acknowledged value survives restart","time":2572,
            "details":{"key":"k1","expected":"v37","got":"VALUE v33"}},
 "simTimeMs":2572,"steps":423,
 "hash":"87794e52715c2e4f691cc5c414e77c8649e50f8e9ee5924df8db0d7402cdafc1"}
```

`status` is `passed`, `failed` or `error`. `failure.kind` is one of `check`,
`exception`, `exit`, `timeout`, `deadlock` or `internal`. The `hash` covers the
run inputs and events; a replay with the same header must produce the same hash.

`groundhog view` summarizes the same file:

```text
scenario  kv-store
seed      1
status    failed (check)
failure   check failed: acknowledged value survives restart [check acknowledged value survives restart]
sim time  2572 ms
steps     423
faults    11
hash      87794e52...
events    1536 (sched.grant×423, net.send×372, net.deliver×370, check×147, disk.write×76, ...)
viewer: .groundhog/traces/kv-store-1.min.html
```

The HTML viewer is a standalone file with a timeline of events; open it in any
browser.

A typical workflow: run many seeds, take the first failing trace, replay it to
confirm, shrink it, then read the minimized trace (fewer faults, smaller time
budget) or view it.

## Supported APIs and limitations

The preload shim virtualizes:

| Area | What is shimmed |
| --- | --- |
| Randomness | `Math.random`, `crypto.randomBytes`/`randomFillSync`/`randomUUID`, `crypto.webcrypto.getRandomValues`/`randomUUID` |
| Time | `Date.now`, `new Date()`, `performance.now`, `process.hrtime`, `process.uptime` |
| Timers | `setTimeout`, `setInterval`, `setImmediate` and their `clear*` counterparts |
| Filesystem | `fs` sync, callback and `fs.promises` (open/read/write/fsync/close/stat/readdir/mkdir/unlink/rename/readFile/writeFile/appendFile/exists/access, ...) |
| Network | `net` servers and sockets (TCP-like streams) |
| DNS | `dns.lookup` and `dns.promises.lookup` |
| Output | `console.*` (forwarded to the trace) |
| Process | `process.exit`; augmented `process.env` with `GROUNDHOG_*` variables |

`http`/`https`/`http2`, `fetch`, `dgram` (UDP) and `dns.resolve*` are also shimmed; `https` runs
plaintext inside the virtual world because TLS is not modeled.

Blocked with `GROUNDHOG_UNSUPPORTED` (never leaked to the real world):
`worker_threads`, `cluster`, asynchronous `child_process`, TLS,
`fs.watchFile`, `chmod`/`chown`, and `SharedArrayBuffer`/`Atomics`.
Crypto hashing and signing are deterministic and left as real Node;
`process.nextTick`, promises and microtasks run inside the granted turn as in
real Node.

See [docs/shim-inventory.md](shim-inventory.md) for the exact status of each
API and the rules for adding a shim.

## FAQ

**Why don't my time-based faults ever fire?**
Virtual time only advances when every process is blocked. A CPU-bound app that
never waits can run to completion in 0 virtual ms. Time-based faults (crashes,
drops) need the app to block on timers, network or async I/O. Fault injection
at synchronous I/O boundaries is not implemented.

**Why does the run differ from production?**
Check the shim inventory. Anything not shimmed behaves like real Node - real
files, real sockets, real time - and breaks determinism. `http`/`fetch`,
`child_process`, workers and the like are outside the simulation.

**Can I test an HTTP server?**
`http`/`https`/`http2` are not simulated. Use `net` directly, or add a shim.
`fetch` and `undici` use the real network.

**Can I spawn child processes or worker threads?**
Not under simulation: `child_process`, `worker_threads` and `cluster` are not
shimmed, and spawning real processes escapes the simulation.

**Why did an acknowledged write disappear after a crash?**
That is the disk model working as intended. Writes are visible immediately but
only survive a crash after `fsync`. A server that acknowledges before fsyncing
can lose data on restart - exactly the class of bug Groundhog is built to
reproduce (the kv-store example seeds it deliberately).

**What is BUGGIFY?**
A fault-injection point in app code: `buggify(tag, p)` returns a value derived
from `(seed, node, tag, call count)`. It is reproducible, is not part of the
pinned fault schedule, and cannot be perturbed by shrinking.

**Is a run reproducible on another machine?**
For the supported APIs the simulation is driven only by the scenario, seed,
pinned faults and time budget, and the trace hash is computed over canonical
JSON. Reproducibility still assumes the same application code and the same
inputs; unshimmed APIs or external state can break it.

**How do I know a replay matched?**
`groundhog replay` prints the original failure, the replayed failure and
`reproduced` when they match. It reports a divergence otherwise and exits
nonzero.

**How do I add support for a missing API?**
Add the shim to `install.ts`, document it in `docs/shim-inventory.md`, and
cover it with a test. Shim modules patch the shared Node module object and
must not route the control channel through shimmed APIs.

**Is Groundhog open source?**
It is source-available under the Groundhog Community License, Version 1.0 -
not an OSI-approved open-source license. See [LICENSE](../LICENSE),
[NOTICE](../NOTICE) and [CITATION.cff](../CITATION.cff).

**Is it production-ready?**
It is an MVP testing harness for your applications, not a production runtime
or library to deploy.
