# Design

## Context

The SDK already virtualizes `net` with a `SimSocket` event emitter and `fs`
with a per-node virtual disk. `http` is currently replaced by a guard that
throws `GROUNDHOG_UNSUPPORTED`, and `fs.createReadStream` falls through to
Node's internal implementation, which bypasses the public `fs` surface and
therefore the virtual disk.

The constraint that shapes both designs is the same: the app must stay
unmodified, so we patch the public module objects, and everything the app can
observe must be deterministic.

## Decisions

### Reuse Node's HTTP implementation instead of writing a parser

`http.createServer` returns a real `http.Server`. We patch only `listen` and
`close`: `listen` creates a simulated `net.Server`, and each accepted
`SimSocket` is wrapped in a `Duplex` adapter and emitted as a `connection` on
the real server. Node's parser, `IncomingMessage`, `ServerResponse` and
framework compatibility (Express, Fastify's Node adapter, ...) then work
unchanged.

For the client, `http.request`/`http.get` inject a `createConnection` that
returns the same adapter around `net.connect`, so the agent, parser and
`ClientRequest` are Node's real ones.

Alternatives considered:

- **Write an HTTP/1.1 parser and client.** Full control, but a large amount of
  security-sensitive code to get wrong, and frameworks depend on the exact
  `IncomingMessage`/`ServerResponse` behavior. Rejected.
- **Keep HTTP blocked.** Cheapest, but it excludes the most common Node
  service shape and makes the "production level" claim hollow. Rejected.

The adapter is a `Duplex`: `_write` forwards to `SimSocket.write`, `_read`
resumes the socket, `_final` ends it, `_destroy` destroys it, and inbound
`data`/`end` are pushed into the stream. `setTimeout`, `setNoDelay` and
`setKeepAlive` are deterministic no-ops, matching the existing `SimSocket`.

### Suppress the automatic `Date` response header

Node caches the HTTP `Date` header value from the real clock at module load,
outside the reach of the `Date` shim; two runs started at different wall-clock
times would produce different response bytes and different trace hashes. The
HTTP shim sets `res.sendDate = false` before invoking the request listener.
An application that sets `Date` explicitly still gets it. This is a documented
determinism trade-off, not a silent behavior change.

### `https` is plaintext inside the simulation

TLS handshakes depend on real entropy and certificates; the virtual world has
neither. `https.createServer`, `https.request` and `https.get` are aliased to
their `http` counterparts. The data never leaves the simulated process, so
confidentiality is not at stake; what is lost is TLS-specific behavior. This
is documented in `docs/shim-inventory.md` and the run logs a one-time note.

### Filesystem streams are ours, not Node's

Node's `fs.ReadStream`/`WriteStream` use internal bindings that bypass the
patched public `fs`. We implement `createReadStream` and `createWriteStream`
as `stream.Readable`/`stream.Writable` subclasses over the virtual fd table
(`openSync`, `readSync`, `writeSync`, `closeSync`). They support `fd`,
`flags`, `mode`, `start`, `end`, `encoding`, `autoClose`, `emitClose` and
`highWaterMark`, emit `open`/`ready`/`close`, and honor `autoClose: false`.

### `fuzz` groups by failure signature

`failureSignature` already classifies a result (status, message, failing
check/exit code). `groundhog fuzz` runs seeds sequentially, records the first
seed and trace path per signature, and stops when `--max-failures` distinct
signatures have been found or the seed budget is exhausted. It prints one line
per signature and exits 1 if anything failed, 0 otherwise. Shrinking is
opt-in per signature (`--shrink`) because it multiplies run cost.

### Version comes from the CLI package manifest

`groundhog --version` prints the version in `packages/cli/package.json`, which
the release checklist keeps in sync with the root and the other workspaces.
The protocol and trace versions remain separate constants.

## Risks

- Frameworks may touch socket properties the adapter does not provide. The
  conformance fixture uses a plain `http` server and client; any missing
  property is added to the adapter rather than worked around in the app.
- HTTP keep-alive can leave a simulated socket open at the end of a run. The
  adapter destroys on stream close and the host's shutdown path already
  destroys remaining connections.
- `fs.cp` recursion needs a depth guard to avoid symlink cycles; the virtual
  disk has symlinks, so `cp` follows them only up to a bounded depth.
