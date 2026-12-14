# viewer Specification

## Purpose

The viewer makes a trace understandable: a terminal summary for quick triage and a standalone HTML timeline for exploring exactly what each simulated node was doing when a failure happened.

## Requirements

### Requirement: Terminal summary
The viewer SHALL print a compact summary of a trace: scenario name, seed, virtual duration, result, failure details and per-node counts of crashes, restarts, network drops and disk errors.

#### Scenario: Failing trace summary
- **WHEN** a trace with a failed invariant is summarized
- **THEN** the output shows the check name, the virtual time and the node that reported it

### Requirement: Standalone HTML timeline
The viewer SHALL generate a single self-contained HTML file with no external assets. It SHALL render one lane per node over virtual time, show network and disk events, highlight injected faults and crashes, and display the failure banner with the check details.

#### Scenario: Opens without a server
- **WHEN** the generated HTML file is opened directly from disk
- **THEN** all styles and scripts work because they are inlined

#### Scenario: Fault visibility
- **WHEN** a trace contains a partition, a crash and a dropped message
- **THEN** each appears distinctly on the timeline

### Requirement: Trace input validation
The viewer SHALL reject malformed traces with a clear error naming the line number, instead of rendering a partial or misleading timeline.

#### Scenario: Corrupt line
- **WHEN** a trace line is not valid JSON
- **THEN** the viewer exits non-zero and reports the line number

### Requirement: Failure signature in the summary

The terminal summary SHALL print the recorded failure signature and the seed
when the trace contains a failed result, so a signature reported by `fuzz`
can be matched to a trace without opening the HTML viewer.

#### Scenario: Failed trace summary

- **WHEN** `groundhog view` is given a trace whose result failed with signature `check:acknowledged value survives restart`
- **THEN** the terminal output includes that signature and the run seed
