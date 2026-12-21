# Architecture

Groundhog runs a real Node.js application, unmodified, inside a deterministic
simulation. The app is a normal child process; everything nondeterministic is
intercepted by a preload (`@arinbalyan/groundhog-sdk-node/register`) and answered by a
simulation host.

## Processes

```
groundhog CLI
  └─ Host (in the CLI process)
       ├─ virtual clock + event heap + scheduler
       ├─ SimNetwork        (TCP-like, per-message latency/faults)
       ├─ VirtualDisk       (per node; page cache vs durable bytes)
       └─ child processes   node --require @arinbalyan/groundhog-sdk-node/register app.js
             ├─ fd 3  host → SDK control responses
             ├─ fd 4  SDK → host control requests
             └─ fd 5  host → SDK events (drained; grants carry the event)
```

The SDK is synchronous on purpose: the app is single-threaded, so every shim
can write one NDJSON request and block until the host answers. That gives the
app ordinary synchronous semantics (`fs.readFileSync`, `server.listen`, ...)
while the host stays in control of time.

## Scheduler

The host grants exactly one event to exactly one process at a time. A process
holds the "running" slot from a grant until it either asks for another event
(`gate`) or starts a request the host must complete (an async disk op). The
host only chooses the next process when every live process is blocked on it
(the quiescence barrier). That is what makes the interleaving independent of
real process startup speed.

Events are ordered by `(virtual time, insertion sequence)`. When no process is
runnable the clock jumps to the next scheduled event. Timers, network
deliveries, disk completions and injected faults are all heap events.

Virtual time only advances when the world is idle, so a CPU-bound app that
never waits can finish in 0 virtual ms. Setting `faults.ioCostMs` charges
virtual time per synchronous `fs`/`net`/`dns` request; crash and partition
ticks are then evaluated at those I/O boundaries as well, so synchronous
workloads can be faulted deterministically. With the default `ioCostMs: 0`,
time-based faults need the app to block on timers, network or async I/O.

## Virtual world

- **Clock**: `Date.now`, `performance.now`, `process.hrtime` and `process.uptime`
  read the host's virtual time (fixed epoch + elapsed ms).
- **Randomness**: `Math.random` and `crypto.randomBytes`/`randomUUID`/
  `getRandomValues` draw from a per-node seeded stream.
- **Network**: listeners, connections and per-direction streams with sequence
  numbers; latency jitter; drops are retransmitted, partitions retry, duplicates
  can be delivered out of order (the SDK reorders by `streamSeq`). Loopback
  names (`localhost`, `127.0.0.1`, `::1`) resolve to the calling node, and each
  connection end is addressed by `(connId, side)` so both ends can live in one
  process.
- **Disk**: per-node virtual files with a page-cache/durable split. Writes are
  visible immediately; `fsync` copies them to durable storage; a crash discards
  everything not durable and closes handles. Real files (app code, node_modules)
  are imported read-only on first access.
- **HTTP/HTTPS**: Node's real HTTP parser and client run against a `Duplex`
  adapter over the simulated sockets. The server's `listen`/`close`/`address`
  are simulated; the automatic `Date` header is suppressed. TLS is not
  modeled, so `https` takes the same plaintext path inside the virtual world.

## Faults

Faults are drawn from seeded streams: crashes (one random live node per tick),
partitions, network drops/duplicates/delays, disk errors and BUGGIFY points.
Every decision that matters is recorded in the trace header as a pinned fault
schedule. Replaying a trace re-applies that schedule instead of rolling dice,
which reproduces the run bit-for-bit (including a determinism hash over the
scenario, faults and all trace events).

`buggify(tag, p)` is counter-based: call N of a tag gets a value derived from
`(seed, node, tag, N)`. It is therefore reproducible without being part of the
fault schedule, and shrinking cannot perturb it.

## Shrinking

A failing trace is delta-debugged: chunks of the pinned fault list are removed,
and a candidate is kept only if it still fails with the *same failure
signature* (so shrinking cannot silently switch to a different bug). Afterwards
the time budget is binary-searched down to just above the failure time. The
result is written as a minimized trace plus a minimized scenario.

## Package boundaries

`protocol` (shared contracts, no dependencies) ← `core` (host, world,
shrinker) ← `cli`; `sdk-node` and `viewer` depend only on `protocol`. No
runtime dependencies outside `protocol` in the simulation packages.
