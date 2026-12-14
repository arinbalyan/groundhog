# Spec Delta

## Purpose

Defines the shared contract between the simulation host, the Node SDK and the tooling: the scenario document, the host <-> SDK wire messages and the trace file format.

## ADDED Requirements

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
