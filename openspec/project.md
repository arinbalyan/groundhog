# Groundhog - project context

## Product

Groundhog is an open-source deterministic simulation testing (DST) harness for
Node.js applications. It runs an unmodified app inside a virtual world - virtual
clock, seeded randomness, simulated TCP network and disk, injected faults -
finds rare bugs, and shrinks each failure to a minimal replayable reproduction.

Primary user flow:

```bash
groundhog run --scenario examples/kv-store/scenario.json --seeds 100
groundhog replay .groundhog/traces/<trace>.jsonl
groundhog shrink .groundhog/traces/<trace>.jsonl
groundhog view   .groundhog/traces/<trace>.jsonl
```

## Stack

- Node.js >= 20, npm workspaces, TypeScript (CommonJS output for the SDK
  preload path), vitest for tests.
- No runtime dependencies in the core packages; Node builtins only.
- OpenSpec for planning; the active change is `add-groundhog-mvp`.

## Conventions

- Determinism is a hard requirement: a run is a pure function of
  `(scenario, seed, pinned faults, maxTimeMs)`.
- The app under test is not modified. The SDK is injected with
  `node --require @arinbalyan/groundhog-sdk-node/register app.js`.
- Host grants one simulated node the right to run at a time; all SDK requests
  are serialized through the host scheduler.
- Traces are self-contained JSONL: header (scenario, seed, faults), events,
  result.
- Faults are recorded concretely (time, kind, node) so the shrinker can remove
  them and replay the remainder.

## Constraints

- MVP supports CommonJS apps and the Node APIs listed in
  `docs/shim-inventory.md`; unsupported APIs fail loudly with `ENOSYS`.
- No runtime dependencies in `protocol`, `core`, `sdk-node`, `viewer`.
- `protocol` is the only shared contract package; dependency directions are
  enforced in `AGENTS.md`.
- Shrinking is bounded and deterministic: it must re-run the failure predicate,
  never trust a cached result.
