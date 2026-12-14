# cli Specification

## Purpose

The `groundhog` command-line interface is the user's entry point for running scenarios, replaying traces, shrinking failures and opening the viewer.

## Requirements

### Requirement: Run command
`groundhog run --scenario <file>` SHALL execute a scenario for one seed or a range of seeds (`--seeds N`), write a trace per run under `.groundhog/traces/` (or `--trace <path>`), and print a concise summary. It SHALL exit 0 when no run failed, 1 when a failure was found and 2 on usage or internal errors.

#### Scenario: Failure exit code
- **WHEN** a run finds a failed invariant
- **THEN** the command prints the failing seed and trace path and exits 1

#### Scenario: Seed sweep stops on first failure
- **WHEN** `--seeds 100` is used and seed 7 fails
- **THEN** the command reports seed 7 and its trace and does not hide it among later seeds

### Requirement: Replay command
`groundhog replay <trace>` SHALL re-run the scenario, seed, pinned faults and time budget stored in the trace header and SHALL report whether the same result is reproduced.

#### Scenario: Reproduced failure
- **WHEN** a failing trace is replayed
- **THEN** the command reports the same failure and exits 1

### Requirement: Shrink command
`groundhog shrink <trace>` SHALL minimize the failure and write the minimized scenario plus a trace, printing how many faults and virtual milliseconds were removed.

#### Scenario: Minimized output
- **WHEN** a failing trace with ten fault entries is shrunk
- **THEN** the command writes a smaller reproduction that still fails and reports the reduction

### Requirement: View command
`groundhog view <trace>` SHALL print a terminal summary and write a standalone HTML viewer next to the trace (or to `--out <file>`).

#### Scenario: Viewer written
- **WHEN** the command is run on a valid trace
- **THEN** an HTML file is written and its path is printed

### Requirement: Usage errors
Unknown commands, missing required options and unreadable files SHALL produce a clear message and a non-zero exit code without a stack trace.

#### Scenario: Missing scenario
- **WHEN** `groundhog run` is invoked without `--scenario`
- **THEN** it prints the required usage and exits 2
