# Spec Delta

## Purpose

Turns a trace into a human-readable summary in the terminal and a standalone HTML timeline that can be opened without the CLI.

## ADDED Requirements

### Requirement: Failure signature in the summary

The terminal summary SHALL print the recorded failure signature and the seed
when the trace contains a failed result, so a signature reported by `fuzz`
can be matched to a trace without opening the HTML viewer.

#### Scenario: Failed trace summary

- **WHEN** `groundhog view` is given a trace whose result failed with signature `check:acknowledged value survives restart`
- **THEN** the terminal output includes that signature and the run seed
