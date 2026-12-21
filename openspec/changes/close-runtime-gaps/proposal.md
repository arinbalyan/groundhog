# Proposal

## Why

Groundhog already runs most unmodified Node.js applications, but three runtime
surfaces still escape or block the simulation - asynchronous `child_process`,
`worker_threads`/`cluster`, and TLS - and one stream-ordering defect makes piped
writes resume late. Those gaps stop Groundhog from being a production DST
harness for arbitrary services, not just test suites.

## What Changes

- **Deterministic multi-thread execution**: `worker_threads` and `cluster`
  workers run as simulated threads whose turns are granted by the host, one
  thread of application code at a time, with shared memory accesses serialized
  by those turns.
- **Asynchronous `child_process`**: `spawn`, `exec`, `execFile` and `fork` start
  dynamic simulated nodes; stdio streams, exit codes, signals and IPC messages
  are delivered as host events. Synchronous variants keep working.
- **TLS**: `tls.connect`/`tls.createServer` and `https` negotiated over the
  simulated sockets with deterministic randomness, or an explicit protocol
  error when a deterministic handshake is impossible. No real TLS socket is
  ever created.
- **Stream ordering**: a piped source resumes and delivers buffered data in the
  same turn it is piped, without waiting for an unrelated host event.
- **Spec truth**: the `sdk-node` spec is updated where it no longer matches the
  implementation (`fs.watch` is supported; unsupported APIs raise
  `GROUNDHOG_UNSUPPORTED`, not `ENOSYS`).

**BREAKING**: `PROTOCOL_VERSION` and `TRACE_VERSION` are bumped because the SDK
and host messages gain thread, child and TLS lifecycle events.

## Capabilities

### New Capabilities

None. The behavior belongs to existing capabilities.

### Modified Capabilities

- `sdk-node`: thread-aware preload and shims (`worker_threads`, `cluster`,
  async `child_process`, TLS), stream ordering, and corrected unsupported-API
  wording.
- `simulation-host`: deterministic multi-thread scheduling and dynamic child
  nodes with their lifecycle events.
- `protocol`: new host/SDK messages and events for thread turns, child
  process stdio/exit, and TLS sessions.

## Impact

- `packages/protocol/src/messages.ts`, `events.ts`, `version.ts`
- `packages/core/src/host.ts`, `network.ts`, `disk.ts`, scheduler
- `packages/sdk-node/src/register.ts`, `channel.ts`, `shims/*` (new
  `worker-threads.ts`, `cluster.ts`, `tls.ts`, expanded `child-process.ts`)
- `docs/protocol.md`, `docs/shim-inventory.md`, `docs/architecture.md`
- Tests: host unit tests, SDK conformance fixtures, e2e determinism/replay
