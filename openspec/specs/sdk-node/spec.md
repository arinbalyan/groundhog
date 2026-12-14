# sdk-node Specification

## Purpose

The Node SDK is a preload shim that virtualizes the sources of nondeterminism an unmodified Node application uses, routing them through the simulation host.

## Requirements

### Requirement: Preload without source changes
The SDK SHALL be installable with `node --require @groundhog/sdk-node/register app.js` (and an ESM import equivalent) and SHALL patch Node builtins before the application loads. The application source SHALL NOT need edits to run under simulation.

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
