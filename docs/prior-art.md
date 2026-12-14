# Prior art: deterministic simulation testing

Groundhog borrows heavily from the systems below. The table records what each
tool actually simulates, whether the app must be adapted, whether it injects
faults, whether it shrinks failures, and whether it consumes real traffic.

"Shrinks failures" means automatic minimization of a failing run. Several tools
give exact replay from a seed, which is a prerequisite but not the same thing.

| Tool | Language | What it simulates | Requires rewriting the app? | Injects faults? | Shrinks failures? | Consumes real traffic? |
| --- | --- | --- | --- | --- | --- | --- |
| FoundationDB Simulation | C++ | A whole FDB cluster in one process: machines, drives, network, time; real FDB code runs on the simulated Flow runtime | No for FDB itself - the production code runs in simulation ([docs](https://apple.github.io/foundationdb/testing)) | Yes - machine/network/datacenter failures, BUGGIFY points ([docs](https://apple.github.io/foundationdb/testing), [BUGGIFY](https://transactional.blog/simulation/buggify)) | Not documented publicly; runs are exactly repeatable ([docs](https://apple.github.io/foundationdb/testing)) | No - synthetic workloads inside the simulation ([docs](https://apple.github.io/foundationdb/testing)) |
| TigerBeetle VOPR | Zig | Replicas, network, disk and clock for the real TigerBeetle code | No for TigerBeetle - production code runs in the simulator ([VOPR docs](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/internals/vopr.md)) | Yes - crashes, restarts, dropped packets, corrupted disk I/O ([liveness post](https://tigerbeetle.com/blog/2023-07-06-simulation-testing-for-liveness/)) | Replays exactly from a seed and commit; no public shrinker documented ([VOPR docs](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/internals/vopr.md)) | No - synthetic clients drive the cluster ([VOPR docs](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/internals/vopr.md)) |
| Antithesis | Platform (containers on a deterministic hypervisor) | The whole system under test plus dependencies, at the hypervisor level: clock, scheduling, network, storage | No - you deploy the system as containers ([product](https://antithesis.com/product/)) | Yes - network partitions, node kills, clock/storage faults ([how it works](https://antithesis.com/docs/introduction/how_antithesis_works/)) | Deterministic replay is documented; automatic minimization is not covered in the docs reviewed ([DST docs](https://antithesis.com/docs/resources/deterministic_simulation_testing/)) | Yes - the real system runs, including its clients ([how it works](https://antithesis.com/docs/introduction/how_antithesis_works/)) |
| madsim | Rust | The async runtime: time, network, filesystem, randomness, task scheduling | Yes - swap tokio/tonic/etc. for madsim's counterparts ([README](https://github.com/madsim-rs/madsim)) | Yes - chaos and failure injection ([README](https://github.com/madsim-rs/madsim)) | Not documented; deterministic reproduction from a seed ([README](https://github.com/madsim-rs/madsim)) | No |
| turmoil | Rust | Tokio hosts in one thread: TCP/UDP, DNS, time, filesystem, seeded scheduling | Yes - write the harness and run the app on turmoil's runtime and drop-in tokio/std replacements ([README](https://github.com/tokio-rs/turmoil)) | Yes - latency, drops, partitions, crashes, torn writes ([README](https://github.com/tokio-rs/turmoil)) | Not documented | No |
| Chronos | TypeScript / Node.js | Clock, network, randomness and concurrency for Node services | Yes - uses Chronos's environment APIs and vitest integration ([README](https://github.com/sx4im/chronos)) | Yes - partitions, crashes, network faults ([README](https://github.com/sx4im/chronos)) | Yes - failure capsules and shrinking ([npm package](https://www.npmjs.com/package/@sx4im/chronos-vitest)) | No |
| moirae | TypeScript | Distributed protocol execution: seeded scheduling, virtual clock, network, disk | Yes - protocol logic runs inside moirae's engine ([README](https://github.com/pchrysostomou/moirae)) | Yes - injected faults; each failure is a replayable seed and trace ([README](https://github.com/pchrysostomou/moirae)) | No shrinker documented; byte-for-byte seed replay ([README](https://github.com/pchrysostomou/moirae)) | No |
| parag-labs/deterministic-sim-testing | Python, TypeScript, Go, Java, C#, Rust | A message-passing system in one deterministic thread: virtual time, network, fault schedule | Yes - the system is written as message-passing nodes inside the simulator ([README](https://github.com/parag-labs/deterministic-sim-testing)) | Yes - crashes, partitions and network faults ([README](https://github.com/parag-labs/deterministic-sim-testing)) | Yes - ships shrink implementations per language ([README](https://github.com/parag-labs/deterministic-sim-testing)) | No |
| Shadow | C / Linux | Real Linux processes co-opted into a discrete-event network simulation by syscall interposition | No - unmodified application code runs as native processes ([Shadow docs](https://shadow.github.io/docs/guide/)) | Network characteristics (latency, packet loss, routing) are modeled ([Shadow docs](https://shadow.github.io/docs/guide/)); general crash injection is not the focus | No - deterministic replication of experiments, not minimization ([Shadow docs](https://shadow.github.io/docs/guide/)) | Yes - it runs the real application and its real traffic ([Shadow docs](https://shadow.github.io/docs/guide/)) |
| Jepsen | Clojure | Nothing - it drives a real distributed system over a real network | No - black-box client and nemesis ([Jepsen](https://jepsen.io/)) | Yes - partitions, crashes, clock skew and other nemeses ([Jepsen](https://jepsen.io/)) | No - it analyses histories rather than shrinking runs ([Jepsen](https://jepsen.io/)) | Yes - generated client operations against the real system ([Jepsen](https://jepsen.io/)) |
| **Groundhog** | TypeScript / Node.js | Clock, randomness, task ordering, TCP network, filesystem with fsync durability, fault schedule | **No** for supported APIs - a preload shim virtualizes Node builtins; the app source is unchanged (see `docs/shim-inventory.md`) | Yes - crash/restart, partitions, drops, delays, disk errors, BUGGIFY | Yes - ddmin over the recorded fault schedule plus time-budget minimization (`packages/core/src/shrink.ts`) | Not yet - recorded real traffic is roadmap; MVP replays scenarios |

## What we do differently

1. **Unmodified Node apps, not a new runtime.** madsim, turmoil, Chronos,
   moirae and parag-labs all ask you to write against their runtime or
   simulator API. Groundhog preloads a shim into an ordinary `node app.js`
   process, so the app keeps using `fs`, `net`, timers and `Date` as usual.
2. **Process-level determinism with a global scheduler.** The host grants
   exactly one simulated node the right to execute app code at a time and
   serializes every SDK request through a seeded scheduler, instead of relying
   on a single-threaded in-process runtime.
3. **Crash-consistency disk model.** Writes are visible immediately but only
   survive a crash after `fsync`, which is what makes ack-before-fsync bugs
   reproducible rather than theoretical.
4. **Failure shrinking as a first-class step.** Traces record the concrete
   fault schedule, and the shrinker minimizes that schedule and the time budget
   while preserving the same failure - the same idea as Antithesis-style test
   case minimization, available in the open-source CLI.
5. **Node.js ecosystem focus.** FoundationDB, TigerBeetle and Shadow target
   other stacks; the JS/TS options above either require a new runtime or do not
   run real app processes.

## Recent sources (2026 refresh)

- FoundationDB's TestHarness2 performs probabilistic determinism checks (5%
  by default, `--unseed-check-ratio`) and preserves both traces when a check
  fails - exact replay is verified, not assumed
  ([TestHarness2 README](https://github.com/apple/foundationdb/blob/main/contrib/TestHarness2/README.md)).
- Antithesis is built on a custom deterministic hypervisor that runs the whole
  system on a single CPU core and parallelizes runs; determinism is enforced
  below the application, not through a runtime API
  ([deterministic hypervisor](https://antithesis.com/blog/deterministic_hypervisor/),
  [how Antithesis works](https://antithesis.com/docs/introduction/how_antithesis_works/)).
- TigerBeetle extends VOPR with protocol-aware DST and argues for physical
  determinism: replicas converge to byte-for-byte identical state
  ([protocol-aware DST](https://tigerbeetle.com/blog/2026-08-20-protocol-aware-dst/),
  [VOPR docs](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/internals/vopr.md)).
- S2's write-up documents the practical path for async Rust teams: a seeded
  simulator plus generated workloads rather than hand-written fault tests
  ([Deterministic simulation testing for async Rust](https://s2.dev/blog/dst)).
- Recent comparisons of madsim, turmoil, loom and shuttle underline the
  trade-off Groundhog avoids: each Rust option buys control by changing the
  runtime or the harness
  ([MadSim vs turmoil](https://faun.dev/toolbox/madsim-vs-turmoil/),
  [Simulation Testing in 2026](https://www.pistack.xyz/posts/2026-11-11-deterministic-simulation-testing-madsim-turmoil-loom-shuttle/)).

## Sources

- FoundationDB simulation: https://apple.github.io/foundationdb/testing
- FoundationDB TestHarness2 determinism checks: https://github.com/apple/foundationdb/blob/main/contrib/TestHarness2/README.md
- BUGGIFY: https://transactional.blog/simulation/buggify
- TigerBeetle VOPR: https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/internals/vopr.md
- TigerBeetle protocol-aware DST: https://tigerbeetle.com/blog/2026-08-20-protocol-aware-dst/
- TigerBeetle liveness simulation: https://tigerbeetle.com/blog/2023-07-06-simulation-testing-for-liveness/
- Antithesis DST overview: https://antithesis.com/docs/resources/deterministic_simulation_testing/
- Antithesis product/how it works: https://antithesis.com/product/ , https://antithesis.com/docs/introduction/how_antithesis_works/
- Antithesis deterministic hypervisor: https://antithesis.com/blog/deterministic_hypervisor/
- S2 DST for async Rust: https://s2.dev/blog/dst
- MadSim vs turmoil: https://faun.dev/toolbox/madsim-vs-turmoil/
- Simulation Testing in 2026: https://www.pistack.xyz/posts/2026-11-11-deterministic-simulation-testing-madsim-turmoil-loom-shuttle/
- madsim: https://github.com/madsim-rs/madsim
- turmoil: https://github.com/tokio-rs/turmoil
- Chronos: https://github.com/sx4im/chronos , https://www.npmjs.com/package/@sx4im/chronos-vitest
- moirae: https://github.com/pchrysostomou/moirae
- parag-labs/deterministic-sim-testing: https://github.com/parag-labs/deterministic-sim-testing
- Shadow: https://shadow.github.io/docs/guide/
- Jepsen: https://jepsen.io/
