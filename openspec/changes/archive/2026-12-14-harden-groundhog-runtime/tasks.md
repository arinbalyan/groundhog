# Tasks

## 0. Research and planning

- [x] 0.1 Refresh `docs/prior-art.md` with the current DST sources (FoundationDB TestHarness determinism checks, Antithesis hypervisor, TigerBeetle protocol-aware DST, S2, madsim/turmoil comparisons)
- [x] 0.2 Draft `proposal.md`, `design.md`, delta specs and this task list
- [x] 0.3 `openspec validate harden-groundhog-runtime`

## 1. Protocol and host

- [x] 1.1 Add `rmdir` to the filesystem call union and the host request router
- [x] 1.2 Add `rmdir` to the virtual disk with unit tests (empty, non-empty, missing, crash durability)

## 2. Node SDK: filesystem

- [x] 2.1 `readdir` with `withFileTypes` returns Dirent-like objects
- [x] 2.2 `copyFile` / `copyFileSync`
- [x] 2.3 `rm` / `rmSync` and `cp` / `cpSync` with a recursion bound
- [x] 2.4 `createReadStream` with `fd`, `start`, `end`, `encoding`, `autoClose`
- [x] 2.5 `createWriteStream` with `flags`, `mode`, `start`, `autoClose`
- [x] 2.6 Keep the unsupported list explicit for `watch`, `chmod`, `chown`, `utimes`

## 3. Node SDK: HTTP

- [x] 3.1 `SimSocket` Duplex adapter (`write`, `read`, `final`, `destroy`, `timeout`, address)
- [x] 3.2 `http.createServer` with simulated `listen`/`close`/`address`
- [x] 3.3 `http.request` / `http.get` with simulated `createConnection`
- [x] 3.4 Deterministic `Date` header policy (`res.sendDate = false`)
- [x] 3.5 `https` aliases with a documented "TLS not modeled" note

## 4. CLI and viewer

- [x] 4.1 `--version` / `-v` prints `groundhog <product version>`
- [x] 4.2 `fuzz` command: seed sweep, signature grouping, `--max-failures`, `--shrink`, trace paths, exit codes
- [x] 4.3 Viewer summary shows the failure signature

## 5. Tests

- [x] 5.1 Unit tests for the disk `rmdir` behavior
- [x] 5.2 Unit tests for the fuzz grouping logic
- [x] 5.3 Conformance fixture: HTTP server + client across two simulated nodes
- [x] 5.4 Conformance fixture: filesystem streams and `cp`/`rm`
- [x] 5.5 E2E determinism: two runs of each conformance fixture have equal trace hashes and replay reproduces
- [x] 5.6 Full `npm run build`, `npm test`, `npm run test:e2e`

## 6. Docs and release

- [x] 6.1 Update `docs/shim-inventory.md` (HTTP, streams, extended fs, TLS caveat)
- [x] 6.2 Update `docs/architecture.md` / `docs/protocol.md` where behavior changed
- [x] 6.3 Align `license` fields in package manifests with the repository license
- [x] 6.4 Add `.github/workflows/release.yml` (tag → build/test/publish with provenance)
- [x] 6.5 Update `README.md` command table

## 7. Integration

- [x] 7.1 Commit on `dev`, merge `dev` into `main`, push both
- [x] 7.2 CI green on `main` and `dev`
