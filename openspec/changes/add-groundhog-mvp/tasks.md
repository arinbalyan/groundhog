# Tasks

## 0. Foundation

- [x] 0.1 Write `AGENTS.md` with layout, commands, determinism rules, dependency boundaries, testing and commit conventions
- [x] 0.2 Research the prior art and write `docs/prior-art.md` with a cited comparison table
- [x] 0.3 Initialize OpenSpec and fill `openspec/project.md`
- [x] 0.4 Draft `proposal.md`, `design.md`, delta specs and this task list
- [x] 0.5 Scaffold npm workspaces, TypeScript configs and package manifests
- [ ] 0.6 Commit the foundation

## 1. Protocol (`packages/protocol`)

- [x] 1.1 Scenario types, defaults and validation
- [x] 1.2 Host/SDK message unions and protocol version
- [x] 1.3 Trace record types, JSONL encode/parse and canonical hash
- [x] 1.4 Unit tests for validation and trace round-trip

## 2. Core primitives (`packages/core`)

- [x] 2.1 Seeded PRNG with named substreams
- [x] 2.2 Virtual clock and event priority queue
- [x] 2.3 Deterministic scheduler with gate/running-node invariants
- [x] 2.4 Unit tests for ordering and seeded reproducibility

## 3. Simulated world (`packages/core`)

- [x] 3.1 TCP-like network: listen/connect/accept/data/close, latency, drops, partitions
- [x] 3.2 Virtual disk: files, handles, cache/durable split, crash recovery
- [x] 3.3 Fault engine: BUGGIFY, crash/restart, partition, net/disk faults, recording
- [x] 3.4 Unit tests for network, disk durability and fault replay

## 4. Host and IPC (`packages/core`)

- [x] 4.1 Node process spawn with fds 3/4/5 and NDJSON framing
- [x] 4.2 Request router (hello, gate, random, timers, net, fs, log, check, buggify, done)
- [x] 4.3 Run lifecycle, virtual-time loop, watchdogs, crash/restart
- [x] 4.4 Trace writer, result classification and determinism hash
- [x] 4.5 Integration test with a tiny fake app

## 5. Node SDK (`packages/sdk-node`)

- [x] 5.1 Control channel (blocking) and event pump (fd 5)
- [x] 5.2 Date/performance/hrtime shims
- [x] 5.3 Math.random and crypto randomness
- [x] 5.4 Timers and immediates
- [x] 5.5 fs sync/async/promises over virtual disk
- [x] 5.6 net server/socket and dns.lookup
- [x] 5.7 `groundhog` global API, console capture, process env
- [x] 5.8 Unit tests for the pure shim families (math, timers, crypto); fs/net/dns/process are covered by the kv-store e2e

## 6. CLI (`packages/cli`)

- [x] 6.1 Argument parsing and help
- [x] 6.2 `run` with seed sweep and trace output
- [x] 6.3 `replay`
- [x] 6.4 `shrink`
- [x] 6.5 `view`
- [x] 6.6 Exit codes and error handling

## 7. Viewer (`packages/viewer`)

- [x] 7.1 Terminal summary
- [x] 7.2 Standalone HTML timeline with node lanes, faults and failure banner
- [x] 7.3 Snapshot/unit tests for generated HTML

## 8. Shrinking (`packages/core`)

- [x] 8.1 Failure predicate and candidate runner
- [x] 8.2 ddmin over the fault schedule
- [x] 8.3 Binary search over the time budget
- [x] 8.4 Minimized scenario/trace output and bounded search
- [x] 8.5 Shrinker test on the example failure (e2e, bounded maxRuns, signature preserved)

## 9. Example app (`examples/kv-store`)

- [x] 9.1 KV server with durable log and a seeded ack-before-fsync bug
- [x] 9.2 Client workload with acked-write invariant and failover
- [x] 9.3 Scenario with crashes, partitions and drops
- [x] 9.4 A passing variant of the scenario
- [x] 9.5 README explaining the bug and how to reproduce it

## 10. E2E, docs and wrap-up

- [x] 10.1 E2E determinism test (same seed -> same hash)
- [x] 10.2 E2E replay and shrink test on the example bug
- [x] 10.3 `docs/architecture.md`, `docs/protocol.md`, `docs/shim-inventory.md`
- [x] 10.4 Full `npm run build && npm test && npm run test:e2e` green
- [ ] 10.5 Update checkboxes, validate OpenSpec, archive `add-groundhog-mvp`
