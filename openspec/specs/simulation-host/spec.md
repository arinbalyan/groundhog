# simulation-host Specification

## Purpose

The simulation host owns the virtual world: it schedules Node processes deterministically, advances virtual time, simulates TCP and disk, injects faults and decides whether a run passed or failed.

## Requirements

### Requirement: Deterministic execution
A run SHALL be a pure function of the scenario, seed, pinned fault schedule and time budget. Given identical inputs, the host SHALL produce an identical ordered event trace and the same result on every execution.

#### Scenario: Same seed, same trace
- **WHEN** the same scenario and seed are run twice
- **THEN** both traces contain the same events in the same order and the same determinism hash

#### Scenario: Different seed, different exploration
- **WHEN** the same scenario is run with two different seeds
- **THEN** the host is allowed to make different scheduling and fault decisions

### Requirement: Cooperative global scheduler
The host SHALL grant at most one simulated node the right to execute application code at a time. A node SHALL yield when it blocks on a simulated operation or asks for its next event. The host SHALL choose the next node to run using a deterministic rule derived from the seed, never from wall-clock arrival order.

#### Scenario: Single runner
- **WHEN** two nodes both have runnable events
- **THEN** exactly one is granted and the other waits until the first yields or blocks

#### Scenario: Arrival order independence
- **WHEN** two nodes' requests reach the host in different real-time orders
- **THEN** the chosen execution order is the same because it is derived from the seed and virtual time

### Requirement: Virtual time
The host SHALL maintain a virtual clock that advances only when no node is runnable, jumping directly to the next due timer, network delivery or disk completion. Timers SHALL fire in (deadline, sequence) order and the clock SHALL never move backwards.

#### Scenario: Sleeping is free
- **WHEN** every node is waiting on a 10 minute timer
- **THEN** the host advances the virtual clock to that deadline without waiting in real time

#### Scenario: Timer tie-break
- **WHEN** two timers share a deadline
- **THEN** they fire in the order they were registered

### Requirement: Simulated network
The host SHALL provide TCP-like connections between nodes: listening ports, connect/accept, ordered stream delivery, close and error events. The network SHALL support configurable latency, message drops, duplication, extra delay and pair partitions, and SHALL deliver nothing across an active partition.

#### Scenario: Data across a partition
- **WHEN** nodes a and b are partitioned and a writes to a connection
- **THEN** the data is not delivered to b until the partition heals, or the connection errors

#### Scenario: Dropped message
- **WHEN** the fault schedule drops a message
- **THEN** the trace records the drop and the receiver never observes the data

### Requirement: Crash-consistent disk
The host SHALL provide a per-node virtual filesystem. Writes SHALL be visible to the node immediately, but SHALL only survive a crash after `fsync`. A crash SHALL discard un-synced data, and a restarted node SHALL see exactly the durable state.

#### Scenario: Acknowledged write without fsync
- **WHEN** an app writes and acknowledges before calling fsync, then crashes
- **THEN** the restarted app does not see the un-synced write

#### Scenario: Fsynced write survives
- **WHEN** an app writes, calls fsync, then crashes
- **THEN** the restarted app reads the written data

### Requirement: Fault injection and recording
The host SHALL inject faults at seeded BUGGIFY points and on a configured schedule: node crash, restart, partition changes, network drops/duplication/delay and disk errors. Every fault that fires SHALL be recorded concretely (virtual time, kind, node, details) in the trace so it can be replayed or removed by the shrinker.

#### Scenario: Crash and restart
- **WHEN** a crash fault fires for a node with restart enabled
- **THEN** the trace records the crash and the restart, and the node comes back after the restart delay with durable disk state only

#### Scenario: Replay uses pinned faults
- **WHEN** a trace's fault schedule is replayed
- **THEN** only those faults are applied and the seeded fault roll is suppressed

### Requirement: Run result classification
The host SHALL classify a run as passed, failed or errored. A failed invariant check, an uncaught application exception or a non-zero exit that was not caused by an injected fault SHALL be a failure. Hitting the time budget with all invariants intact SHALL be a pass.

#### Scenario: Invariant violation
- **WHEN** the app reports a failed `groundhog.check`
- **THEN** the run fails and the trace records the check name and details

#### Scenario: Injected crash is not a failure
- **WHEN** a node exits because of an injected crash fault
- **THEN** the run is not failed for that exit alone
