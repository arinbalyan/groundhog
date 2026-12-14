# Spec Delta

## Purpose

The Node SDK is a preload shim that virtualizes the sources of nondeterminism an unmodified Node application uses, routing them through the simulation host.

## ADDED Requirements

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
