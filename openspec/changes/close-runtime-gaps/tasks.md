# Tasks

## 1. Stream callback ordering

- [ ] 1.1 Add a deterministic regression fixture `test/fixtures/streams/pipe.js` that pipes a `PassThrough` into a simulated write stream, keeps writing under backpressure, and records the order of write callbacks versus a timer; verify it fails on the current loop and passes after the fix.
- [ ] 1.2 Fix the SDK loop so it drains `nextTick` and microtasks before every blocking gate read (`packages/sdk-node/src/register.ts`); verify the new fixture and `npm test`.
- [ ] 1.3 Re-run the winston file transport suite in `/tmp/gh-realworld/winston` and record the pass count in `docs/shim-inventory.md`; verify the rotation tests now pass.

## 2. Asynchronous child processes

- [x] 2.1 Add child spawn/stdio/exit/kill/IPC messages to `packages/protocol/src/messages.ts` and `events.ts`, bump `PROTOCOL_VERSION` and `TRACE_VERSION`, and verify the protocol tests cover the new shapes.
- [x] 2.2 Deliver child lifecycle events to the parent and keep virtual time from passing a live child in `packages/core/src/host.ts`; verify with host unit tests for stdio order, exit and kill.
- [x] 2.3 Implement `spawn`, `exec`, `execFile` and `fork` with `ChildProcess` stdio streams and IPC in `packages/sdk-node/src/shims/child-process.ts`; verify with conformance fixtures under `test/fixtures/child-async/`.
- [x] 2.4 Document the messages in `docs/protocol.md` and the shim in `docs/shim-inventory.md`; verify `openspec validate --specs`.

## 3. Thread scheduling

- [ ] 3.1 Add thread start/stop/turn-grant/message/exit messages to the protocol and bump the versions; verify the protocol tests.
- [ ] 3.2 Track `(nodeId, threadId)` participants and grant turns to exactly one thread in `packages/core/src/host.ts`; verify a unit test that two runnable threads never run together and that the same seed gives the same grant order.
- [ ] 3.3 Implement the shared-memory turn gate (`SharedArrayBuffer` plus `Atomics.wait`/`notify`) in the SDK loop; verify a fixture where two threads alternate and the trace is identical across runs.

## 4. worker_threads and cluster

- [ ] 4.1 Implement `packages/sdk-node/src/shims/worker-threads.ts` (`Worker`, `parentPort`, `workerData`, `postMessage`, `terminate`); verify a two-worker conformance fixture runs twice with equal hashes and replays.
- [ ] 4.2 Implement `cluster.fork` and worker messaging on top of the thread runtime; verify a cluster fixture with a shared listening port.
- [ ] 4.3 Document thread support and its limits in `docs/shim-inventory.md` and `docs/architecture.md`.

## 5. TLS

- [ ] 5.1 Make `tls.connect`/`tls.createServer` fail with `GROUNDHOG_UNSUPPORTED` and keep `https` as the documented plaintext alias; verify a fixture shows no real TLS socket is opened.
- [ ] 5.2 Implement the deterministic TLS 1.3 record layer behind `GROUNDHOG_TLS=1` using seeded `node:crypto` primitives; verify interop against Node's own TLS client and server fixtures with identical trace hashes.
- [ ] 5.3 Add the TLS/https fixtures to the conformance suite and document the feature flag and its limits.

## 6. Integration

- [ ] 6.1 Correct the `sdk-node` spec truth (`fs.watch` is supported; unsupported APIs raise `GROUNDHOG_UNSUPPORTED`) and verify `openspec validate close-runtime-gaps --strict`.
- [ ] 6.2 Run `npm run build && npm test && npm run test:e2e && openspec validate --specs` and update `AGENTS.md` only if commands changed.

## Workflow follow-up

- Commit on `dev`, merge into `main`, push, and confirm CI is green.
- Archive the change with `openspec archive close-runtime-gaps --yes` once the operator accepts the result.
