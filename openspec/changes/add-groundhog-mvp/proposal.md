# Proposal

## Why

Distributed and concurrent Node.js systems fail on rare interleavings that are
almost impossible to reproduce in CI. Deterministic simulation testing makes a
run a pure function of a scenario and a seed, so any failure can be replayed and
minimized. Existing JavaScript options require rewriting the app against a new
runtime; Groundhog runs an unmodified Node process under a preload shim.

## What Changes

- Add a simulation host that runs multiple Node processes in a virtual world:
  virtual clock, seeded PRNG, deterministic task scheduler, simulated TCP
  network and crash-consistent disk, fault injection.
- Add a Node SDK preload shim that virtualizes time, randomness, timers, `fs`
  and `net` without changing application source.
- Add a wire protocol between host and SDK plus a self-contained JSONL trace
  format.
- Add a CLI with `run`, `replay`, `shrink` and `view` commands.
- Add failure shrinking over the recorded fault schedule and time budget.
- Add an HTML timeline viewer.
- Add an example unmodified KV app with a deliberately seeded durability bug
  and an invariant that catches it.

## Capabilities

### New Capabilities

- `protocol`: host <-> SDK messages, scenario schema and trace format.
- `simulation-host`: deterministic scheduler, virtual time, network, disk,
  faults, run lifecycle and failure classification.
- `sdk-node`: preload shim for Node builtins and the `groundhog` app API.
- `cli`: command-line entry points and exit codes.
- `shrinking`: fault-schedule minimization and replay.
- `viewer`: terminal summary and standalone HTML timeline.

### Modified Capabilities

None - this is the first change.

## Impact

- New monorepo under `packages/` (protocol, core, sdk-node, cli, viewer).
- New example app under `examples/kv-store/`.
- New docs: prior art, architecture, protocol, shim inventory.
- No runtime dependencies are added to the core packages.
- MVP supports CommonJS apps and the Node APIs listed in the shim inventory;
  unsupported APIs fail with `ENOSYS` rather than silently escaping the
  simulation.
