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

### Requirement: Version reporting

The CLI SHALL support `--version` (and `-v`) and print the product version as
`groundhog <version>`, taken from the CLI package manifest. It SHALL exit 0
without requiring a scenario or any other argument.

#### Scenario: Version flag

- **WHEN** the user runs `groundhog --version`
- **THEN** it prints `groundhog 0.1.0` (or the current product version) and exits 0

### Requirement: Fuzz command

The CLI SHALL provide `groundhog fuzz --scenario <file>` that runs a scenario
across a seed range, groups failures by their failure signature, keeps the
first trace for each distinct signature, and prints one line per signature
with the seed, occurrence count and trace path. It SHALL support `--seeds`,
`--start-seed`, `--max-failures` and `--shrink`, and SHALL stop once the
distinct-failure bound is reached.

#### Scenario: Distinct failures grouped

- **WHEN** a fuzz sweep over 20 seeds finds the same invariant failure on 5 seeds and an exit failure on 1 seed
- **THEN** it reports two signatures, with the first seed and trace for each

#### Scenario: Bounded sweep

- **WHEN** `--max-failures 1` is given and the first seed fails
- **THEN** the sweep stops after that distinct failure is recorded

#### Scenario: Exit code

- **WHEN** the sweep finds at least one failure
- **THEN** the command exits 1; when it finds none it exits 0
