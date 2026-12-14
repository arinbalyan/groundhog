# Design

## Context

See `proposal.md` for motivation and the specs for the behavioral contract. The
hard constraint is that the app under test is an ordinary Node process: we
cannot ask it to `await` a simulator API, and we cannot control V8's internal
microtask order from outside the process. Everything below follows from that.

## Goals / Non-Goals

**Goals:**
- Total determinism for a fixed `(scenario, seed, pinned faults, maxTimeMs)`.
- Unmodified CommonJS app source; preload-only integration.
- Realistic-enough TCP and crash-consistent disk to reproduce acked-write loss.
- Self-contained traces that replay and shrink.

**Non-Goals:**
- Controlling OS threads, worker_threads, native addons or untracked syscalls.
- Bit-for-bit parity with real Node scheduling. Simulation deliberately
  serializes tasks; apps that depend on intra-node concurrency may behave
  differently.
- HTTP/2, TLS, `fetch`/undici, UDP, or Windows support in the MVP.

## Decisions

### 1. One OS process per simulated node, with a preload shim

Alternative: run apps in `vm` contexts or worker threads in-process. Rejected:
`vm` cannot block on simulated I/O without freezing the host, and worker threads
do not let us intercept a real app's builtin modules as transparently as
`--require`. A child process is a real Node app, and the host can kill it for a
crash fault.

### 2. Three file descriptors: blocking control in/out plus an async event pipe

- fd 3 (host -> SDK) and fd 4 (SDK -> host) carry newline-delimited JSON
  request/response. The SDK uses `fs.readSync`/`fs.writeSync` (captured before
  patching) so a request is a natural blocking point.
- fd 5 (host -> SDK) carries asynchronous events: timer fires, network data,
  accept/connect, disk completions, shutdown.

Alternative: a single async channel. Rejected because we need a synchronous
decision point: the SDK must ask "may I run this callback?" and block until the
host answers. The blocking channel makes the process a cooperatively scheduled
coroutine without rewriting the app.

### 3. Global cooperative scheduler: exactly one node runs at a time

The host tracks a `runningNode`. It responds to that node's requests until the
node blocks (an operation that must wait) or asks for its next event (a gate
request). Only then can another node be granted. Ready nodes are ordered by
(due virtual time, seeded node priority), never by pipe arrival order.

Alternative: let all nodes run concurrently and only serialize host messages.
Rejected because the host cannot distinguish "node is thinking" from "node will
send a request in a microsecond", so real-time arrival would leak into the
order.

### 4. Virtual time as a discrete-event priority queue

Events are `(time, seq)` ordered. Time advances only when no node is runnable,
jumping to the next due event. All generated decisions (latency, drops,
scheduler tie-breaks, random values) come from one seeded PRNG with named
substreams, so adding a new decision site does not perturb unrelated streams.

### 5. Virtual disk with a page-cache/durable split

Each file has visible bytes and durable bytes. `write` updates visible bytes;
`fsync` copies visible to durable; a crash resets visible to durable. This is
the minimum model that reproduces ack-before-fsync bugs, and it is much cheaper
than modeling torn sectors. Torn writes are listed as future work.

### 6. Concrete fault schedule, pinned-fault replay

Faults are recorded as concrete entries (`{time, kind, node, ...}`). Replay with
a pinned schedule suppresses seeded fault rolls and applies exactly those
entries. The shrinker runs ddmin over that array and then binary-searches the
time budget. Alternative: shrink the seed or the PRNG decision sequence.
Rejected: seed space is not orderable, and removing a decision shifts every
later decision, making the predicate unstable.

### 7. Trace is the source of truth for replay

The header embeds the full scenario, seed, faults and budget. The result line
carries a SHA-256 hash over canonicalized events (no wall clock, no PIDs), used
by determinism tests and replay verification.

### 8. TypeScript, CommonJS output, zero runtime dependencies

The SDK preload path is `--require`, which needs CommonJS. Keeping every package
CommonJS avoids dual-package hazards and keeps the shim simple. Node builtins
provide JSON, crypto, heap-free data structures and child processes.

## Risks / Trade-offs

- **Serialized tasks change app semantics** -> Document it, keep the scheduler
  model explicit, and design the example app to be correct under cooperative
  scheduling. Apps that deadlock because a handler blocks on its own server will
  be reported as a deadlock/timeout, not silently pass.
- **Unsupported Node APIs could escape the simulation** -> Patch the module
  exports and throw `ENOSYS` for anything unimplemented; maintain
  `docs/shim-inventory.md`; e2e asserts no real writes.
- **Child process overhead limits scale** -> MVP targets tens of nodes and
  short runs; the scheduler is O(log n) per event.
- **Shrinking is expensive (each candidate is a full run)** -> Bound candidate
  runs, cache nothing across candidates, print progress, and minimize faults
  before binary-searching time.
- **fd-based IPC is Unix-centric** -> Document Linux/macOS support for the MVP;
  Windows is a non-goal.
- **A crashing app can hang the host** -> Per-request and per-run wall-clock
  watchdogs kill the process group and record an error result.

## Migration Plan

Greenfield: no migration. Rollback is deleting the new packages; the OpenSpec
change stays unarchived until the MVP is accepted.
