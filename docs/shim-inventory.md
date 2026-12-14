# Node shim inventory

`@groundhog/sdk-node/register` is preloaded into every simulated process. It
replaces the nondeterministic parts of the Node surface with requests to the
host. Anything not listed here behaves like real Node (and is therefore a
source of nondeterminism if your app uses it).

| API | Status | Notes |
| --- | --- | --- |
| `Math.random` | shimmed | seeded per-node stream, batched |
| `crypto.randomBytes` / `randomFillSync` / `randomUUID` | shimmed | seeded stream |
| `crypto.webcrypto.getRandomValues` / `randomUUID` | shimmed | seeded stream |
| `Date.now`, `new Date()` | shimmed | virtual clock, epoch `2020-01-01T00:00:00Z` |
| `performance.now`, `process.hrtime`, `process.uptime` | shimmed | virtual clock |
| `setTimeout` / `setInterval` / `setImmediate` + `clear*` | shimmed | host timers; immediates run as 0 ms timers |
| `fs` sync, callback and `fs.promises` | shimmed | open/read/write/fsync/close/stat/fstat/lstat/readdir/mkdir/mkdtemp/unlink/rename/readFile/writeFile/appendFile/exists/access/symlink/readlink/realpath/truncate/ftruncate; readFile/writeFile/appendFile also accept an fd |
| `net` server/socket | shimmed | listen/connect/write/end/destroy/closeServer; TCP-like stream. Direct `new net.Socket({fd})` (Node stdio) stays a real socket |
| `dns.lookup` and `dns.promises.lookup` | shimmed | host resolves node ids and IPs; other names fail |
| `console.*` | shimmed | forwarded to the host log (trace) |
| `process.exit` | shimmed | reports `done` to the host before exiting |
| `process.env` | augmented | `GROUNDHOG_NODE_ID`, `GROUNDHOG_SEED`, `GROUNDHOG_APP_ROOT`, `GROUNDHOG_CTL_IN/OUT/EVT` |
| `child_process`, `worker_threads`, `cluster` | blocked | throws `GROUNDHOG_UNSUPPORTED` instead of escaping the simulation |
| `http` / `https` / `http2` | blocked | use `net` directly, or add a shim; throws `GROUNDHOG_UNSUPPORTED` |
| `fetch`, `undici` | blocked | throws `GROUNDHOG_UNSUPPORTED` |
| `fs.watch`, `fs.watchFile` | not shimmed | real filesystem events |
| `net` TLS, `dgram`, `dns.resolve*` | blocked / not shimmed | TLS and dgram throw `GROUNDHOG_UNSUPPORTED`; `dns.resolve*` is unsupported |
| `SharedArrayBuffer` / `Atomics` | not shimmed | no shared-memory scheduling control |
| `crypto` hashing/signing | not shimmed | deterministic and left as real Node |
| `process.nextTick`, promises, microtasks | not shimmed | run inside the granted turn, as in real Node |

## Rules

- Shim modules use `import x = require("node:x")` so the shared module object
  can be patched (an ES namespace copy is sealed).
- The control channel captures the real `fs.readSync`/`writeSync` at load time;
  it must never go through the shimmed `fs`.
- A shim that needs an async result must keep the app's pending work counted
  (`retain`/`release`) so the host does not finish the node early.
- Adding a shim means adding it to `install.ts`, documenting it here, and
  covering it with a test.
