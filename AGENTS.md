# Groundhog

Groundhog is an open-source deterministic simulation testing (DST) harness for
Node.js applications. It runs an unmodified app inside a virtual world (virtual
clock, seeded randomness, simulated TCP network and disk, injected faults),
finds rare bugs, and shrinks each failure to a minimal replayable reproduction.

The repo is a planning-driven project: OpenSpec lives in `openspec/` and is the
source of truth for what is being built. Read `openspec/project.md` first.

## Repo layout

```
packages/protocol   Shared TS types: scenario, SDK/host messages, trace format
packages/core       Simulation host: scheduler, clock, PRNG, network, disk, faults, shrinker
packages/sdk-node   Node.js preload shim that virtualizes time, randomness, fs, net
packages/cli        `groundhog` command: run, replay, shrink, view
packages/viewer     Trace summary + standalone HTML timeline viewer
examples/kv-store   Example unmodified Node app with deliberately seeded bugs
test/e2e            End-to-end tests that build and run real scenarios
docs                Prior art, architecture, protocol, shim inventory
openspec            OpenSpec project context, specs and changes
```

## Commands

Use Node.js >= 20 (CI uses Node 22+) and npm workspaces.

```bash
npm install            # install dev deps and link workspaces
npm run build          # tsc, in dependency order
npm test               # unit tests (vitest)
npm run test:e2e       # build + end-to-end tests
npm run typecheck      # tsc --noEmit-equivalent project check
npm run lint           # currently the same as typecheck (no linter yet)

# Try it
node packages/cli/bin/groundhog.js run --scenario examples/kv-store/scenario.json --seed 1
node packages/cli/bin/groundhog.js run --scenario examples/kv-store/scenario.json --seeds 20
node packages/cli/bin/groundhog.js replay .groundhog/traces/<trace>.jsonl
node packages/cli/bin/groundhog.js shrink .groundhog/traces/<trace>.jsonl
node packages/cli/bin/groundhog.js view   .groundhog/traces/<trace>.jsonl
```

## Determinism rules (non-negotiable)

- Every source of nondeterminism in a simulated run must come from the host:
  clock, randomness, task ordering, network, disk, faults.
- Never use `Date.now()`, `Math.random()`, real timers, real sockets or real
  files in `packages/core`. Use `Clock`, `Prng` and the simulated subsystems.
- The SDK shim must capture the original Node builtins before patching them and
  must use the originals for its own control channel.
- Only one simulated node executes app code at a time. The host grants that
  right explicitly; do not add side channels that let another node run.
- A run is a pure function of `(scenario, seed, pinned faults, maxTimeMs)`.
  If you add a decision, route it through the seeded PRNG or record it as a
  fault/decision in the trace.
- No wall-clock timestamps, PIDs, hostnames or object addresses in trace data
  that feeds the determinism hash.

## Dependency boundaries

- `protocol` imports nothing from other Groundhog packages.
- `core` imports `protocol` only (plus Node builtins).
- `sdk-node` imports `protocol` only (plus Node builtins). It must not import
  `core` or `cli`.
- `viewer` imports `protocol` only.
- `cli` may import `core`, `protocol` and `viewer`.
- No runtime dependencies in `protocol`, `core`, `sdk-node` or `viewer`.
  Dev dependencies are fine. Ask before adding a runtime dependency anywhere.

## Testing requirements

- Every new behavior in `core` needs a unit test: PRNG streams, virtual clock,
  scheduler ordering, network delivery/partition, disk durability, shrinker
  reduction, trace round-trip.
- Every SDK shim needs a test that runs a tiny app under the shim and asserts
  deterministic output.
- E2E: `test/e2e/determinism.test.ts` must prove identical traces for identical
  inputs; `test/e2e/shrink.test.ts` must prove a known failure shrinks and
  replays; `test/e2e/example.test.ts` must run the example scenario.
- Run the tests yourself. Never report a subagent's "tests pass" without
  executing the command in this workspace.

## Commit / PR conventions

- Conventional Commits: `feat:`, `fix:`, `test:`, `docs:`, `chore:`, `refactor:`.
- One logical change per commit; keep the tree green (`npm run build && npm test`).
- Reference the OpenSpec change (`add-groundhog-mvp`) in commit bodies.
- Update `openspec/changes/add-groundhog-mvp/tasks.md` checkboxes in the same
  commit as the work they describe.
- No generated artifacts (`dist/`, `node_modules/`, `.groundhog/`) in commits.

## Docs

- `docs/prior-art.md` - what other DST systems do and what we do differently.
- `docs/architecture.md` - host/scheduler/network/disk design.
- `docs/protocol.md` - host <-> SDK wire protocol and trace format.
- `docs/shim-inventory.md` - exactly which Node APIs are virtualized.
- OpenSpec artifacts live in `openspec/`.

## Definition of done for a change

1. Behavior is specified in OpenSpec and the delta spec is updated.
2. Code compiles (`npm run build`), typechecks and is tested (`npm test`).
3. E2E determinism/replay holds for anything touching the host or SDK.
4. Docs updated (protocol, shim inventory, architecture) when behavior changes.
5. `tasks.md` checkbox updated; no scope expansion without asking the operator.
