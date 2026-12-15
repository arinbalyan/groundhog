# Design

## Context

The host runs one OS process per simulated node. Each process has a single
thread of application code, gated by the host over a synchronous NDJSON
control channel (fds 3/4, events on fd 5). Child processes already join the
world as dynamic nodes for the synchronous `child_process` APIs, and the host
refuses to advance virtual time past a live child. See `proposal.md` for why
the remaining surfaces matter and the specs for the required behavior.

## Goals / Non-Goals

**Goals:**

- One scheduling model that covers nodes and threads: at most one thread of
  application code runs at a time, chosen deterministically.
- Asynchronous child processes and IPC built on the existing dynamic-node
  machinery.
- TLS that is deterministic or explicitly unsupported - never a real socket.
- A stream-ordering fix backed by a regression test, not a workaround.

**Non-Goals:**

- Parallel execution for speed. Determinism wins over throughput.
- Simulating non-Node binaries in child processes.
- Certificate authority behavior beyond what Node already provides.

## Decisions

### Threads are schedulable participants of a node

A worker thread is not a new OS process: it shares the node's disk, network
identity and control channel. The host tracks `(nodeId, threadId)` and grants
turns per thread. Request ids stay per thread and every request carries its
thread id, so the host can attribute responses.

The main thread is the process's sole control-channel reader (a multiplexer):
worker requests are written to fd 4 under a `SharedArrayBuffer`/`Atomics`
mutex, and the main thread reads fd 3, routing responses and grants to the
owning thread's mailbox with `Atomics.notify`. A worker blocks in
`Atomics.wait` on its mailbox whenever it has no turn or no response yet. The
host only requests a new gate when every live thread is waiting, so at most
one thread of application code runs at a time.

Alternatives considered: spawning a separate process per worker (wrong
semantics - workers share memory), letting each thread read the control
channel itself (races on the pipe), or letting threads run concurrently and
only ordering trace events (nondeterministic application behavior).

### Asynchronous children reuse dynamic nodes

`spawn`/`exec`/`execFile`/`fork` create a dynamic node exactly like the
synchronous path, but the parent is not blocked: the host returns a handle and
delivers stdio, exit and IPC events through the parent's event queue. The
parent's `ChildProcess` streams are SDK wrappers over those events. The
existing rule that virtual time cannot pass a live child keeps the run
deterministic; `close` is delivered only after stdio drains.

### TLS: deterministic JS record layer, or an explicit refusal

Node's TLS uses OpenSSL, whose RNG cannot be seeded from the `crypto` shim, so
a real handshake makes traces nondeterministic. The design is a TLS 1.3
record layer implemented in the SDK on top of `node:crypto` primitives
(X25519, HKDF, AES-GCM/ChaCha20-Poly1305), with all nonces and keys derived
from the seeded randomness and the handshake transcript. Until that exists,
`tls.connect`/`createServer` fail with `GROUNDHOG_UNSUPPORTED` and `https`
keeps the documented plaintext alias - the same behavior the specs already
allow for "cannot be provided deterministically".

Alternatives considered: accepting nondeterministic TLS (rejected - breaks
the core determinism rule), or blocking `https` entirely (worse; plaintext
inside the virtual world is already useful and documented).

### Stream ordering is fixed at the loop, with a regression fixture

The current loop can start a synchronous gate read while a `nextTick` queued
by a stream is still pending, so a piped source resumes only when an
unrelated host event arrives. The loop must drain ticks and microtasks before
every blocking read. The fix is validated by a fixture that pipes a
`PassThrough` into a simulated write stream and asserts callback order before
any timer fires; the winston rotation tests are the acceptance check.

### Protocol and trace versions bump

New thread, child and TLS lifecycle events change the wire and trace shapes,
so `PROTOCOL_VERSION` and `TRACE_VERSION` increase together and old traces are
rejected with a clear error.

## Risks / Trade-offs

- [Worker top-level code runs outside SDK callbacks] → The worker's entry module is itself dispatched as a turn; the SDK preloads before it and blocks the thread at the first host wait, so no application code runs without a turn.
- [Atomics on shared memory cannot be intercepted] → Serialize turns so only one thread mutates shared memory at a time; document that data races inside a single turn are the app's own.
- [TLS is a large surface] → Land the refusal first, the record layer behind a feature flag, and test against Node's own TLS client/server in both directions.
- [Child stdio is real OS pipe I/O] → Deliver through host events and never advance virtual time while a child lives; drain stdio before `close`.
- [Protocol bump breaks old SDKs] → Keep the version handshake and produce an explicit incompatibility error.

## Migration Plan

1. Land the stream-ordering fix and its fixture first (no protocol change).
2. Add asynchronous child messages and thread messages behind the bumped
   `PROTOCOL_VERSION`; update the SDK and host together.
3. Ship the TLS refusal, then the deterministic record layer.
4. Regenerate docs and traces; old traces fail with a version error by
   design.
