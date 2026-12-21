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

## Versioning

This file is the single source of truth for where the product version lives.
If a file is not listed here, it does not carry the product version. Today the
product version is `0.1.1`.

Three independent version numbers exist, and they change for different reasons:

- **Product version** (`0.1.1`): the release version of Groundhog. It appears
  in package metadata, NOTICE, CITATION.cff and the user docs.
- **Protocol version** (`PROTOCOL_VERSION` in
  `packages/protocol/src/version.ts`): the wire format between host and SDK.
- **Trace version** (`TRACE_VERSION` in the same file): the JSONL trace format.

`PROTOCOL_VERSION` and `TRACE_VERSION` are integers and are *not* the product
version. Never bump them as part of a product release.

### Product version locations

| Location | Exact field / text | Controls | Update on release? |
| --- | --- | --- | --- |
| `package.json` | `"version": "0.1.1"` | Root workspace version | Yes |
| `packages/cli/package.json`, `packages/core/package.json`, `packages/protocol/package.json`, `packages/sdk-node/package.json`, `packages/viewer/package.json` | `"version": "0.1.1"` | Per-package version | Yes, all five |
| `packages/cli/package.json`, `packages/core/package.json`, `packages/sdk-node/package.json`, `packages/viewer/package.json` | `"@arinbalyan/groundhog-<pkg>": "0.1.1"` dependency pins | Inter-workspace dependency versions | Yes, keep equal to the package versions |
| `package-lock.json` | Root and workspace `"version"` fields plus the same `@arinbalyan/groundhog-*` pins | Lockfile record of the above | Yes, but only by regenerating (see below) |
| `NOTICE` | `Version: 0.1.1`, `Version: 0.1.1 (or the version you used)`, `(Version 0.1.1)` citation example | Distribution/attribution notice | Yes, every occurrence |
| `CITATION.cff` | `version: "0.1.1"` and `date-released: "2026-12-14"` | Machine-readable citation metadata | Yes; set `date-released` to the release date |
| `README.md` | `Version 0.1.1. Status: MVP.` and the citation line `version 0.1.1` | User-facing project page | Yes, both |
| `docs/product.md` | `0.1.1 (MVP)` | Product guide | Yes |

Line numbers drift; match the exact text, not a line number. Run
`grep -rn "0\.1\.0" --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.git --exclude-dir=.groundhog .`
to find the current occurrences.

### Protocol and trace versions

`packages/protocol/src/version.ts` holds `PROTOCOL_VERSION` and `TRACE_VERSION`.
The host sends `PROTOCOL_VERSION` in its handshake (`packages/core/src/host.ts`),
the SDK sends it on register (`packages/sdk-node/src/register.ts`), and trace
headers and the trace reader use `TRACE_VERSION` (`packages/protocol/src/trace.ts`).
`docs/protocol.md` describes both; the trace example in `docs/product.md` shows
the trace version.

- Bump `PROTOCOL_VERSION` only for an incompatible host <-> SDK message change
  (message shape, handshake or semantics), so an old SDK is rejected instead of
  silently misbehaving.
- Bump `TRACE_VERSION` only for an incompatible trace format change (header,
  event or result fields or their meaning). Keep old traces replayable where
  feasible, or document the migration; the reader rejects a mismatched version.
- When either changes, update `docs/protocol.md` and any examples that show the
  number in the same commit.

### Release checklist

1. Choose the new product version (semver) and the release date.
2. Update every "Yes" row above: root `package.json`; all five
   `packages/*/package.json` versions; the `@arinbalyan/groundhog-*` dependency
   pins in the workspace package manifests; every occurrence in `NOTICE`;
   `version` and `date-released` in `CITATION.cff`; both spots in `README.md`;
   and `docs/product.md`.
3. Regenerate the lockfile with `npm install --package-lock-only` and check that
   `package-lock.json` now carries the new version and pins.
4. Re-run the grep from above with the old version and confirm no stale product
   occurrence is left (an occurrence is only acceptable if it is a protocol or
   trace number that happens to match).
5. Run `npm run build && npm test && npm run test:e2e`.
6. Commit with `chore(release): vX.Y.Z` referencing the OpenSpec change and
   merge to `main`. The Release workflow publishes every workspace version that
   is not yet on npm, in dependency order (protocol, core, sdk-node, viewer,
   cli). It needs the `NPM_TOKEN` repository secret; nothing is published by
   hand.

### Do not

- Do not bump `PROTOCOL_VERSION` or `TRACE_VERSION` for a product release.
- Do not hand-edit `package-lock.json`; regenerate it with npm.
- Do not leave `NOTICE` or `CITATION.cff` stale - they are legal and citation
  artifacts, not just docs.
- Do not add a new copy of the version string to code or docs; reference the
  package metadata or this table instead.
- Do not merge a release before the tree is green; CI publishes on merge.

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
