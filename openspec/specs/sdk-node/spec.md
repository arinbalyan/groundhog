# sdk-node Specification

## Purpose

The Node SDK is a preload shim that virtualizes the sources of nondeterminism an unmodified Node application uses, routing them through the simulation host.

## Requirements

### Requirement: Preload without source changes
The SDK SHALL be installable with `node --require @arinbalyan/groundhog-sdk-node/register app.js` (and an ESM import equivalent) and SHALL patch Node builtins before the application loads. The application source SHALL NOT need edits to run under simulation.

#### Scenario: Unmodified app runs
- **WHEN** an app that uses timers, `fs` and `net` is started with the preload
- **THEN** it runs against the simulated world without any change to its own files

### Requirement: Virtualized time and randomness
The SDK SHALL replace `Date`, `performance.now`, `process.hrtime`, `Math.random`, `crypto.randomBytes`, `crypto.randomUUID` and `crypto.getRandomValues` with host-backed deterministic implementations. Reading the clock SHALL NOT advance virtual time.

#### Scenario: Repeated random values
- **WHEN** an app calls `Math.random()` twice in two runs with the same seed
- **THEN** it observes the same two values in the same order

#### Scenario: Date follows virtual time
- **WHEN** the host advances virtual time by 500 ms
- **THEN** `Date.now()` in the app reflects that advance

### Requirement: Virtualized timers
The SDK SHALL route `setTimeout`, `setInterval`, `setImmediate` and their clear functions through the host clock so that callbacks fire at virtual deadlines and in deterministic order.

#### Scenario: Timer fires in virtual time
- **WHEN** the app schedules a 1 second timeout
- **THEN** the callback fires when the virtual clock reaches the deadline, not after a real second

### Requirement: Virtualized filesystem and network
The SDK SHALL route `fs`, `fs/promises`, `net` and `dns.lookup` operations through the host. It SHALL capture the original builtins before patching and use them only for its own control channel.

#### Scenario: No real I/O escape
- **WHEN** the app writes a file through the shim
- **THEN** nothing is written to the real filesystem; the data lives in the node's virtual disk

#### Scenario: Internal channel unaffected
- **WHEN** the SDK reads a host message
- **THEN** it uses the original `fs` functions and is not itself simulated

### Requirement: Explicit unsupported APIs
Any patched module function that the SDK does not support SHALL throw an error with code `ENOSYS` and a message naming the API, instead of falling through to the real implementation.

#### Scenario: Unsupported API fails loudly
- **WHEN** the app calls an unsupported `fs` function
- **THEN** it receives an `ENOSYS` error naming that function

### Requirement: Application API
The SDK SHALL expose `globalThis.groundhog` with `check(name, ok, details)`, `buggify(tag, probability)`, `log(message)` and `nodeId`. Checks SHALL be reported to the host as invariant results; buggify SHALL return a host-decided boolean and record the decision.

#### Scenario: Check reported
- **WHEN** the app calls `groundhog.check("no-lost-writes", false, { key: "k" })`
- **THEN** the host records a failed check with that name and details

#### Scenario: Buggify is deterministic
- **WHEN** the same buggify call happens in two runs with the same seed
- **THEN** it returns the same boolean

### Requirement: HTTP and HTTPS over the simulated network

The SDK SHALL route `http` and `https` servers and clients through the
simulated network. It SHALL reuse Node's HTTP implementation by bridging
simulated sockets to it, so `IncomingMessage`, `ServerResponse`, request
parsing and common frameworks behave as they do in Node. `https` SHALL be
served by the same path with TLS explicitly not modeled.

#### Scenario: HTTP server and client on two nodes

- **WHEN** one simulated node listens with `http.createServer` and another requests it with `http.get`
- **THEN** the request reaches the server through the simulated network and the client receives the response body and status

#### Scenario: HTTPS alias documented

- **WHEN** an app uses `https.createServer` and `https.get`
- **THEN** it works through the same simulated plaintext path and the run records that TLS is not modeled

### Requirement: Deterministic HTTP response metadata

The SDK SHALL prevent the automatic HTTP `Date` header from injecting the
real clock into response bytes. An application that sets `Date` explicitly
SHALL still be able to send it.

#### Scenario: Two runs produce identical bytes

- **WHEN** the same HTTP app runs twice with the same seed at different wall-clock times
- **THEN** the response bytes are identical and the trace hashes match

### Requirement: Filesystem streams

The SDK SHALL provide `fs.createReadStream` and `fs.createWriteStream` backed
by the virtual filesystem rather than Node's internal file bindings. They
SHALL support `fd`, `flags`, `mode`, `start`, `end`, `encoding`, `autoClose`,
`emitClose` and `highWaterMark`, and SHALL emit the documented `open`,
`ready`, `close` and stream events.

#### Scenario: Streamed round trip

- **WHEN** an app writes a file with `createWriteStream` and reads it back with `createReadStream`
- **THEN** the bytes match and nothing touches the real filesystem

#### Scenario: Partial range

- **WHEN** `createReadStream` is given `start` and `end`
- **THEN** only that inclusive byte range is emitted

### Requirement: Extended filesystem operations

The SDK SHALL support `readdir` with `withFileTypes`, `copyFile`, `cp`, `rm`
and `rmdir` on the virtual filesystem, in sync, callback and promise forms
where Node provides them. Unsupported operations SHALL continue to fail with
an explicit unsupported-API error.

#### Scenario: Recursive copy and remove

- **WHEN** an app copies a directory tree with `fs.cpSync` and removes it with `fs.rmSync`
- **THEN** the copy is complete and the original tree is gone from that node's virtual disk

#### Scenario: Unsupported metadata call

- **WHEN** an app calls `fs.watch`
- **THEN** the SDK throws an error naming `fs.watch` instead of escaping to the real filesystem
