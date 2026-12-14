# shrinking Specification

## Purpose

Shrinking turns a failing trace into the smallest reproduction that still exhibits the same failure, so a developer can debug it instead of the noise around it.

## Requirements

### Requirement: Failure predicate
The shrinker SHALL re-run candidates and accept a candidate only if it reproduces a failure of the same kind as the original (same failed invariant name when one is recorded, otherwise any failure). It SHALL never accept a passing or errored run.

#### Scenario: Same invariant required
- **WHEN** the original failure was the check `acked-writes-durable`
- **THEN** a candidate that fails a different check is rejected

### Requirement: Fault schedule minimization
The shrinker SHALL apply delta debugging (ddmin) over the pinned fault schedule, trying to remove chunks of faults while preserving the failure, and SHALL keep the smallest failing subset it finds.

#### Scenario: Redundant faults removed
- **WHEN** only one of five recorded faults is needed to trigger the failure
- **THEN** the resulting schedule contains that fault and not the other four

#### Scenario: Empty schedule tried first
- **WHEN** the failure reproduces without any faults
- **THEN** the shrinker returns an empty fault schedule

### Requirement: Time budget minimization
After minimizing faults, the shrinker SHALL binary-search the virtual time budget down to the smallest value that still reproduces the failure.

#### Scenario: Earlier failure point
- **WHEN** the failure occurs at virtual time 4000 of a 20000 ms budget
- **THEN** the minimized budget is at most the first time that still fails, within a documented tolerance

### Requirement: Bounded and deterministic
Shrinking SHALL be bounded by a maximum number of candidate runs and SHALL be deterministic for the same input trace. It SHALL print progress and SHALL leave the original trace untouched.

#### Scenario: Budget exhausted
- **WHEN** the maximum number of candidates is reached
- **THEN** the best failing candidate found so far is returned with a note that the search was bounded

### Requirement: Shrunk output
The shrinker SHALL write a minimized scenario JSON containing the scenario, seed, pinned faults and time budget, plus a replayable trace of the minimized run.

#### Scenario: Replayable output
- **WHEN** the minimized scenario is run by the CLI
- **THEN** it reproduces the same failure
