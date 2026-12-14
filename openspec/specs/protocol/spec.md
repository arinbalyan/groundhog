# protocol Specification

## Purpose

Defines the shared contract between the simulation host, the Node SDK and the tooling: the scenario document, the host <-> SDK wire messages and the trace file format.

## Requirements

### Requirement: Scenario document
The system SHALL accept a JSON scenario document describing the run: a name, a seed, a virtual time budget, one or more node definitions (id template, command, count, env, restart policy), fault configuration and optional initial virtual files. The parser SHALL apply documented defaults and SHALL reject unknown top-level fields and invalid values with an actionable error.

#### Scenario: Minimal scenario
- **WHEN** a scenario contains a name, `maxTimeMs` and one node with a command
- **THEN** parsing succeeds and defaults are applied for seed, node count and fault rates

#### Scenario: Invalid scenario
- **WHEN** a scenario node has an empty command array
- **THEN** parsing fails with an error naming the offending node

### Requirement: Host-SDK messages
The host and SDK SHALL exchange newline-delimited JSON messages with a numeric request id. Every SDK request SHALL receive exactly one host response carrying the same id, either a result or an error with a code and message. Messages SHALL be versioned and the SDK SHALL refuse to run against an incompatible host.

#### Scenario: Request/response correlation
- **WHEN** the SDK sends a request with id 7 and the host answers it
- **THEN** the response carries id 7 and the SDK resolves the matching pending call

#### Scenario: Version mismatch
- **WHEN** the SDK's protocol version differs from the host's
- **THEN** the SDK exits with a clear error instead of running the app

### Requirement: Trace file
A trace SHALL be a JSONL file whose first line is a header containing the protocol version, the full scenario, the seed, the pinned fault schedule and the time budget; subsequent lines SHALL be events stamped with virtual time and a monotonic sequence number; the final line SHALL be a result record with status, failure details and a determinism hash. The trace SHALL be self-contained so it can be replayed without the original scenario file.

#### Scenario: Replay from a trace
- **WHEN** `groundhog replay` reads a trace header
- **THEN** it can re-run the scenario, seed, faults and time budget without any other input file

#### Scenario: Determinism hash excludes wall clock
- **WHEN** the same run is executed twice on different machines
- **THEN** the determinism hashes are equal because only virtual time and simulated data feed the hash

### Requirement: Filesystem directory removal

The filesystem call union exchanged between the SDK and the host SHALL include
a directory-removal operation, and the host SHALL route it to the virtual disk
of the requesting node. Unknown filesystem operations SHALL be rejected as
protocol errors rather than ignored.

#### Scenario: Directory removed through the wire

- **WHEN** an app calls `fs.rmdirSync` on a directory under the shim
- **THEN** the SDK sends the directory-removal call and the host removes it from that node's virtual disk

#### Scenario: Unknown operation rejected

- **WHEN** an SDK sends a filesystem call the host does not know
- **THEN** the host answers with an error naming the operation and the app sees a failure instead of a silent success
