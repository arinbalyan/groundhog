# Node shim inventory

`@arinbalyan/groundhog-sdk-node/register` is preloaded into every simulated process. It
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
| `fs` sync, callback and `fs.promises` | shimmed | open/read/write/fsync/fdatasync/close/stat/fstat/lstat/readdir(+/`withFileTypes`)/mkdir/rmdir/mkdtemp/unlink/rename/readFile/writeFile/appendFile/exists/access/symlink/readlink/realpath/truncate/ftruncate/copyFile/cp/rm; readFile/writeFile/appendFile also accept an fd |
| `fs.createReadStream` / `createWriteStream` | shimmed | own `Readable`/`Writable` over the virtual fd table; supports `fd`, `start`/`end`, `encoding`, `autoClose` |
| `fs.watch` | shimmed | polling watcher over the virtual disk (50 ms simulated interval, `recursive` supported); reports `change`/`rename` |
| `net` server/socket | shimmed | listen/connect/write/end/destroy/closeServer; TCP-like stream. Direct `new net.Socket({fd})` (Node stdio) stays a real socket |
| `http` / `https` | shimmed | Node's real HTTP parser and client bridged to `SimSocket`; server `listen`/`close`/`address` are simulated. Automatic `Date` response header is suppressed for determinism. TLS is **not** modeled: `https` uses the same plaintext in-process path |
| `dns.lookup` and `dns.promises.lookup` | shimmed | host resolves node ids and IPs; other names fail |
| `dns.resolve4` / `resolve6` / `resolve` (+ promises) | shimmed | `resolve4`/`resolve` map the host lookup; `resolve6` is empty; record queries fail with `ENODATA` |
| `http2` | shimmed | Node's real HTTP/2 over `HttpSocket`; plaintext h2c only. `createSecureServer`/`https:` authorities run the same plaintext path because TLS is not modeled |
| `fetch` | shimmed | Node `Request`/`Response`/`Headers` over the simulated `http`/`https` stack; follows redirects, honors abort signals, response body is buffered |
| `child_process` | shimmed | `spawn`, `exec`, `execFile` and `fork` start simulated child nodes; stdio and IPC are host events, and the child's `process.stdout`/`stderr`/`stdin`/`send` route over its control channel. `spawnSync`, `execSync` and `execFileSync` run a child to completion. Only Node executables are simulated; shell operators are rejected |
| `dgram` | shimmed | UDP sockets over the simulated network: bind/send/close/address/connect and `message`/`listening`/`close` events; multicast and broadcast toggles are no-ops |
| `console.*` | shimmed | forwarded to the host log (trace) |
| `process.exit` | shimmed | reports `done` to the host before exiting |
| `process.env` | augmented | `GROUNDHOG_NODE_ID`, `GROUNDHOG_SEED`, `GROUNDHOG_APP_ROOT`, `GROUNDHOG_CTL_IN/OUT/EVT` |
| `worker_threads`, `cluster` | blocked | throws `GROUNDHOG_UNSUPPORTED` instead of escaping the simulation |
| `tls` | blocked | throws `GROUNDHOG_UNSUPPORTED` |
| `fs.watchFile`/`unwatchFile`, `chmod`, `chown`, `utimes`, `link`, `readv`/`writev`, `opendir`, `statfs`, `glob` | blocked | throws `GROUNDHOG_UNSUPPORTED` rather than touching the real filesystem |
| `net` TLS | blocked | TLS throws `GROUNDHOG_UNSUPPORTED`; `https` runs plaintext inside the virtual world |
| `SharedArrayBuffer` / `Atomics` | not shimmed | no shared-memory scheduling control |
| `crypto` hashing/signing | not shimmed | deterministic and left as real Node |
| `process.nextTick`, promises, microtasks | not shimmed | run inside the granted turn, as in real Node |

## Known limits and why

- **TLS**: Node's TLS is OpenSSL. The handshake draws from OpenSSL's internal
  RNG, which the seeded `crypto` shim cannot control, so a real handshake would
  make traces nondeterministic. `https` therefore runs plaintext inside the
  virtual world. A deterministic TLS would need a JS implementation.
- **`worker_threads` / `cluster`**: real threads run concurrently. Making them
  deterministic would require pausing every thread outside its granted turn,
  which JavaScript cannot do without cooperative hooks in every thread.
- **`child_process`**: only Node executables are simulated, as dynamic nodes
  in the same virtual world. Non-Node binaries and shell operators are
  rejected with `GROUNDHOG_UNSUPPORTED` rather than leaking to the real OS.

## Rules

- Shim modules use `import x = require("node:x")` so the shared module object
  can be patched (an ES namespace copy is sealed).
- The control channel captures the real `fs.readSync`/`writeSync` at load time;
  it must never go through the shimmed `fs`.
- A shim that needs an async result must keep the app's pending work counted
  (`retain`/`release`) so the host does not finish the node early.
- Adding a shim means adding it to `install.ts`, documenting it here, and
  covering it with a test.
