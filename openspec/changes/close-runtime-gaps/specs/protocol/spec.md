# protocol Delta

## ADDED Requirements

### Requirement: Thread lifecycle messages

The host/SDK message contract SHALL include worker thread lifecycle: a request to start a thread (with its entry module, worker data and environment), a request to stop it, thread turn grants, and events for messages between threads and for thread exit with a code. Every message SHALL carry the thread id alongside the node id so the trace can attribute events to the exact thread.

#### Scenario: Worker start and exit

- **WHEN** an SDK starts a worker and the worker exits with code 0
- **THEN** the trace records the thread start and exit under the same node with distinct thread ids

#### Scenario: Thread message delivery

- **WHEN** a worker posts a message to its parent
- **THEN** the parent receives it as an event whose order is fixed by the seed

### Requirement: Child process messages

The contract SHALL include child process lifecycle: start with command, arguments, environment and stdio options; stdin writes; stdout/stderr chunks; exit with code and signal; kill with a signal; and IPC message send/receive for forked children. Child stdio events SHALL be delivered in order and attributed to the child handle that the parent requested.

#### Scenario: Stdio event ordering

- **WHEN** a child writes to stdout and stderr and then exits
- **THEN** the parent's events carry the data in order followed by the exit event

#### Scenario: Kill request

- **WHEN** the parent kills a child with `SIGTERM`
- **THEN** the host delivers a kill request to the child and the exit event reports the signal
