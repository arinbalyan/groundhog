# Groundhog

Deterministic simulation testing (DST) for unmodified Node.js applications.

Groundhog runs your Node app inside a virtual world - a virtual clock, seeded
randomness, a simulated TCP network and disk, and injected faults - so a whole
run is a pure function of a scenario and a seed. When something breaks,
Groundhog records a trace, replays the failure bit-for-bit, and shrinks it to a
minimal, reproducible case.

Version 0.1.0. Status: MVP.

## Why

Distributed and I/O-heavy Node services fail in ways that are rare, timing
dependent, and hard to reproduce: a crash between an acknowledgement and an
`fsync`, a duplicated packet, a restart during a write. Real hardware and real
time make those bugs appear once in a thousand runs.

Groundhog replaces the nondeterministic parts of the Node environment with a
seeded simulation, so you can:

- **find rare bugs** by exploring many seeds and fault schedules;
- **replay deterministically** - the same scenario, seed and pinned faults
  produce the same run and the same trace hash;
- **shrink failures** to a minimal fault schedule and time budget that still
  reproduce the same failure.

## Features

- Unmodified Node apps: a preload shim virtualizes `fs`, `net`, `http`/`https`,
  `dns`, timers, `Math.random`/`crypto` randomness, `Date`/`performance`,
  `console` and `process` - your app keeps calling ordinary Node APIs.
- Filesystem streams (`createReadStream`/`createWriteStream`) and the common
  `fs` operations (`copyFile`, `cp`, `rm`, `rmdir`, `readdir` with dirents) run
  on the virtual disk.
- Virtual clock and seeded PRNG; every scheduling decision is deterministic.
- Simulated TCP network with latency, drops, duplicates, delays and
  partitions.
- Virtual disk with a page cache and durable storage, so crash consistency
  bugs (ack-before-fsync) are reproducible.
- Fault injection: crashes, restarts, partitions, network drops, duplicates,
  delays, disk errors and BUGGIFY points.
- JSONL traces, deterministic replay, failure shrinking, seed-sweep fuzzing
  with failure-signature grouping, and a terminal plus standalone HTML
  timeline viewer.
- Multi-node scenarios (server/client, replicas, ...) with one simulated node
  executing at a time.

## Install and quickstart

Requires Node.js >= 20 and npm.

```bash
npm install
npm run build
```

Run the example key-value app:

```bash
node packages/cli/bin/groundhog.js run --scenario examples/kv-store/scenario.json --seed 1
```

Explore more seeds:

```bash
node packages/cli/bin/groundhog.js run --scenario examples/kv-store/scenario.json --seeds 20
```

Sweep seeds and group distinct failures (optionally shrinking each one):

```bash
node packages/cli/bin/groundhog.js fuzz --scenario examples/kv-store/scenario.json --seeds 20 --max-failures 5
node packages/cli/bin/groundhog.js fuzz --scenario examples/kv-store/scenario.json --seeds 5 --shrink
```

Replay, shrink and view a failure:

```bash
node packages/cli/bin/groundhog.js replay .groundhog/traces/<trace>.jsonl
node packages/cli/bin/groundhog.js shrink .groundhog/traces/<trace>.jsonl
node packages/cli/bin/groundhog.js view   .groundhog/traces/<trace>.jsonl
```

Development commands:

```bash
npm test           # unit tests (vitest)
npm run test:e2e   # build + end-to-end tests
npm run typecheck  # project typecheck
npm run lint       # currently the same as typecheck
```

## Example failing run

The example KV store has a seeded bug: under `buggify("ack-before-fsync")` the
server acknowledges a write before fsyncing it, so a crash can lose an
acknowledged value. Seed 1 finds it:

```text
$ node packages/cli/bin/groundhog.js run --scenario examples/kv-store/scenario.json --seed 1
seed 1: failed check: check failed: acknowledged value survives restart (5761 ms virtual, 709 steps)
trace: .groundhog/traces/kv-store-1.jsonl
```

Replay the trace:

```text
$ node packages/cli/bin/groundhog.js replay .groundhog/traces/kv-store-1.jsonl
original: failed check failed: acknowledged value survives restart
replayed: failed check failed: acknowledged value survives restart
reproduced
```

Shrink it:

```text
$ node packages/cli/bin/groundhog.js shrink .groundhog/traces/kv-store-1.jsonl
faults 41 -> 11, time 20000 -> 2573 ms, 49 run(s)
failure: check failed: acknowledged value survives restart
minimized trace: .groundhog/traces/kv-store-1.min.jsonl
minimized scenario: .groundhog/traces/kv-store-1.min.scenario.json
```

## Repository layout

```
packages/protocol   Shared TS types: scenario, SDK/host messages, trace format
packages/core       Simulation host: scheduler, clock, PRNG, network, disk, faults, shrinker
packages/sdk-node   Node.js preload shim that virtualizes time, randomness, fs, net
packages/cli        `groundhog` command: run, replay, shrink, view
packages/viewer     Trace summary + standalone HTML timeline viewer
examples/kv-store   Example unmodified Node app with deliberately seeded bugs
test/e2e            End-to-end tests that build and run real scenarios
docs                Product, architecture, protocol and shim documentation
openspec            OpenSpec project context, specs and changes
```

## Supported APIs and limitations

Shimmed: `fs` (including streams and promises), `net` (servers and sockets),
`http`/`https`/`http2` (Node's real parsers and clients over the simulated
network; TLS itself is not modeled), `fetch`, `dgram` (UDP), `dns.lookup`/`resolve*`, timers, seeded
`Math.random`/`crypto` randomness, virtual time (`Date`, `performance`,
`process.hrtime`, `process.uptime`), `console`, and `process.exit`.

Blocked with `GROUNDHOG_UNSUPPORTED`: `worker_threads`, `cluster`, the
asynchronous `child_process` APIs (synchronous Node commands are simulated), TLS, `fs.watchFile`, `chmod`/`chown`, and
shared-memory concurrency. They are blocked rather than leaked to the real
world. See [docs/shim-inventory.md](docs/shim-inventory.md) for the exact list,
the rules, and why some APIs are architecturally hard.

## Documentation

- [docs/product.md](docs/product.md) - product guide: concepts, scenarios,
  reading traces, FAQ.
- [docs/architecture.md](docs/architecture.md) - host, scheduler, virtual world,
  faults and shrinking.
- [docs/prior-art.md](docs/prior-art.md) - how Groundhog compares to other DST
  systems.
- [docs/protocol.md](docs/protocol.md) - scenario JSON, host ⇄ SDK protocol and
  trace format.
- [docs/shim-inventory.md](docs/shim-inventory.md) - exactly which Node APIs are
  virtualized.

## License and citation

Groundhog is source-available under the **Groundhog Community License,
Version 1.0** (see [LICENSE](LICENSE)). It is not an OSI-approved open-source
license. Personal and non-commercial use, modification and distribution are
permitted with attribution; organizations may use it internally, but public or
commercial use must credit and cite the project. Reselling Groundhog itself or
offering it as a hosted service requires a separate commercial license.

Attribution details are in [NOTICE](NOTICE); machine-readable citation metadata
is in [CITATION.cff](CITATION.cff). When citing, use: Groundhog, Groundhog
contributors, https://github.com/arinbalyan/groundhog, version 0.1.0.
