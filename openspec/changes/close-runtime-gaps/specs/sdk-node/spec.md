# sdk-node Delta

## ADDED Requirements

### Requirement: Worker threads and cluster

The SDK SHALL run `worker_threads.Worker` and `cluster.fork` workers inside the simulation, as additional threads of the same virtual world. Each thread SHALL execute application code only during a host-granted turn, SHALL see the same virtual clock, disk and network, and SHALL exchange `postMessage`/`cluster` messages deterministically. `SharedArrayBuffer` and `Atomics` SHALL be usable for coordination between threads, with the SDK using `Atomics.wait` to pause a thread that has no turn.

#### Scenario: Worker messages are deterministic

- **WHEN** a main thread starts two workers that post messages back
- **THEN** two runs with the same seed deliver the same messages in the same order

#### Scenario: Shared counter

- **WHEN** workers increment a shared `Int32Array` counter with `Atomics.add`
- **THEN** the final value is the number of increments and the trace is identical on replay

### Requirement: Asynchronous child processes

The SDK SHALL support `child_process.spawn`, `exec`, `execFile` and `fork` by starting a simulated child node. The returned `ChildProcess` SHALL expose `stdin`, `stdout`, `stderr`, `pid`, `kill()` and the `spawn`, `exit`, `close`, `error` and `message` events, with stdio and exit delivered as host events. `fork` SHALL provide IPC `send`/`message` delivery. Commands that are not Node executables SHALL fail with `GROUNDHOG_UNSUPPORTED` instead of running for real.

#### Scenario: Async child stdio

- **WHEN** an app spawns a Node child and reads its stdout
- **THEN** the output arrives through the simulated pipe and the child's exit code is reported

#### Scenario: Forked IPC

- **WHEN** an app forks a child and sends it a message
- **THEN** the child receives the message and its reply reaches the parent

### Requirement: TLS over the simulated network

The SDK SHALL route `tls.connect`, `tls.createServer` and `https` through the simulated sockets. The handshake SHALL use only host-seeded randomness so that identical inputs produce identical traces. When a deterministic handshake cannot be provided, the SDK SHALL fail with `GROUNDHOG_UNSUPPORTED` rather than opening a real TLS socket.

#### Scenario: HTTPS request

- **WHEN** a client requests an `https` server on another simulated node
- **THEN** the request and response travel through the simulated network and two runs produce the same trace

#### Scenario: No real socket

- **WHEN** an app calls `tls.connect` to an external host
- **THEN** no real TLS connection is opened

### Requirement: Stream callback ordering

The SDK SHALL deliver stream callbacks in the order Node does: a piped source SHALL resume and deliver already-buffered data without waiting for an unrelated host event, and write callbacks SHALL run after their data is consumed.

#### Scenario: Piped writer

- **WHEN** a `PassThrough` is piped to a simulated write stream and more data is written
- **THEN** each write callback runs in order before the app's next timer

## MODIFIED Requirements

### Requirement: Explicit unsupported APIs
Any patched module function that the SDK does not support SHALL throw an error with code `GROUNDHOG_UNSUPPORTED` and a message naming the API, instead of falling through to the real implementation.

#### Scenario: Unsupported API fails loudly
- **WHEN** the app calls an unsupported `fs` function
- **THEN** it receives a `GROUNDHOG_UNSUPPORTED` error naming that function

### Requirement: Extended filesystem operations
The SDK SHALL support `readdir` with `withFileTypes`, `copyFile`, `cp`, `rm`
and `rmdir` on the virtual filesystem, in sync, callback and promise forms
where Node provides them. Unsupported operations SHALL continue to fail with
an explicit unsupported-API error.

#### Scenario: Recursive copy and remove
- **WHEN** an app copies a directory tree with `fs.cpSync` and removes it with `fs.rmSync`
- **THEN** the copy is complete and the original tree is gone from that node's virtual disk

#### Scenario: Unsupported metadata call
- **WHEN** an app calls `fs.chmod`
- **THEN** the SDK throws an error naming `fs.chmod` instead of escaping to the real filesystem
