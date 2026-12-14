# Spec Delta

## Purpose

The `groundhog` command line: run scenarios, replay and shrink traces, open the viewer, and report usage errors.

## ADDED Requirements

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
