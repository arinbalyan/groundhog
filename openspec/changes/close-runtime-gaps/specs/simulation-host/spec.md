# simulation-host Delta

## ADDED Requirements

### Requirement: Dynamic child nodes

The host SHALL be able to add and remove simulated nodes while a run is in progress, for child processes and worker threads. A dynamically added node SHALL join the same virtual world (clock, disk, network, fault schedule), SHALL be scheduled by the same deterministic rule, and SHALL be removed after it exits.

#### Scenario: Child joins the world

- **WHEN** a node starts a child process
- **THEN** the child uses the same virtual clock, disk and network as its parent

#### Scenario: Child exit is an event

- **WHEN** a child process exits
- **THEN** the host records the exit with its virtual time and delivers it to the parent in order with other events

### Requirement: Live child blocks virtual time

While a child process is alive, the host SHALL NOT advance virtual time past its pending exit event, and the parent SHALL remain blocked until the child's exit, stdio drain and IPC delivery complete.

#### Scenario: Parent waits for a child

- **WHEN** a node starts a child process and blocks on it
- **THEN** the child runs to completion in the same virtual world before the parent resumes

### Requirement: Deterministic thread turns

For worker threads, the host SHALL treat each thread as a schedulable participant and SHALL grant at most one thread of application code the right to run at a time. The grant order SHALL be derived from the seed and virtual time. A thread SHALL block on a host operation or yield for its next turn, and the host SHALL never let two threads execute application code concurrently.

#### Scenario: Single thread runs

- **WHEN** a main thread and two workers are all runnable
- **THEN** exactly one of them executes and the others wait for their turn

#### Scenario: Same seed, same interleaving

- **WHEN** the same worker scenario runs twice with the same seed
- **THEN** the granted order and the resulting trace are identical

## MODIFIED Requirements

### Requirement: Cooperative global scheduler
The host SHALL grant at most one simulated node (or thread of a node) the right to execute application code at a time. A node SHALL yield when it blocks on a simulated operation or asks for its next event. The host SHALL choose the next node to run using a deterministic rule derived from the seed, never from wall-clock arrival order.

#### Scenario: Single runner
- **WHEN** two nodes both have runnable events
- **THEN** exactly one is granted and the other waits until the first yields or blocks

#### Scenario: Arrival order independence
- **WHEN** two nodes' requests reach the host in different real-time orders
- **THEN** the chosen execution order is the same because it is derived from the seed and virtual time
