# Proposal

## Why

The MVP proves the core loop - virtual time, seeded scheduling, faults,
shrinking - but it blocks the two APIs nearly every real Node service uses:
`http`/`https` and filesystem streams. A harness that cannot run an HTTP server
or stream a file cannot be trusted on production code. At the same time,
production users need a way to run a scenario across many seeds, group the
failures it finds, and report a version - not just a single `run`.

This change hardens Groundhog from "runs the example" to "runs a realistic
Node service, finds distinct failures across a seed sweep, and stays
reproducible".

## What Changes

- Run `http` and `https` applications on the simulated network. Node's own
  HTTP parser and client are reused, bridged to `SimSocket` through a Duplex
  adapter, so frameworks that build on `http` keep working. TLS is not
  modeled: `https` uses the same in-process plaintext path inside the virtual
  world, and that limitation is documented.
- Add `fs.createReadStream` / `fs.createWriteStream` plus the common missing
  filesystem operations (`copyFile`, `cp`, `rm`, `rmdir`, `readdir` with
  `withFileTypes`).
- Add `groundhog fuzz`: sweep seeds, group failures by `failureSignature`,
  keep the first trace per signature, and stop at a bounded number of distinct
  failures.
- Add `groundhog --version` and make the package license metadata match the
  repository license.
- Add conformance fixtures that run real apps through the host, and extend the
  e2e determinism tests to HTTP and streaming workloads.
- Refresh `docs/prior-art.md` and `docs/shim-inventory.md`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `protocol`: the filesystem call union gains directory removal.
- `sdk-node`: HTTP/HTTPS, filesystem streams and extended filesystem calls.
- `cli`: version reporting and the `fuzz` command.
- `viewer`: the terminal summary reports the failure signature.

## Out of Scope

- `child_process`, `worker_threads`, `cluster`, `http2`, `dgram`, TLS
  handshakes and `fetch` remain unsupported and fail loudly.
- Real npm publishing is a workflow task, not a runtime capability; the
  repository version stays `0.1.0` until the operator cuts a release.
