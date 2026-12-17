# ADR 0006: Telemetry behind a provider interface

- Status: Accepted
- Date: 2026-11-22

## Context

The four cluster pills are a visible part of the product, but real metrics come from heterogeneous agents (`tegrastats`, DCGM/NVML, `/proc/stat`). Wiring them directly into the shell would entangle rendering with transport.

## Decision

Define `TelemetryProvider` with `sample()`, `subscribe(handler)`, `start()` and `stop()`. Phase 1 ships `SimulatedTelemetryProvider`, which mutates the four sample rows every 1.5 s and notifies subscribers. The shell renders whatever the provider emits; a `WebSocketTelemetryProvider` can be dropped in later without changing the strip or popover.

## Consequences

- Layout and interaction can be reviewed offline with no agents running.
- The provider seam is explicit in the wiring roadmap and glossary.
- Simulation data lives in one module; there is no risk of mock values leaking into view code.
- Real providers will need reconnect/backoff behaviour, which the interface already accommodates via `start`/`stop`.
