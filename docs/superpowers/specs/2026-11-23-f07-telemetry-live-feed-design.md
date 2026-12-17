# F07 — Telemetry: live WebSocket feed + real sparklines + detail popover

- Date: 2026-11-23
- Status: proposed
- Source: Gemini conversation turn 2 (multi-machine CPU/GPU cluster monitoring) and wiring roadmap
  item 4 (`WebSocketTelemetryProvider` streaming `tegrastats`, DCGM/NVML, `/proc/stat`).
- Depends on: F01 (daemon seam).
- Ticket: "F07: live telemetry feed" — see ticket backlog.
- Invariants: ADR 0006 (TelemetryProvider seam), ADR 0004 (telemetry is shell chrome, not a view),
  38 px strip with the four named nodes.

## Intent / why

The strip should show **real** cluster metrics from the four nodes, with real sparkline history and
the per-node detail the conversation asked for (per-core loads, running processes, thermal
throttles). The provider seam already exists; this track implements the live provider and enriches
the popover without changing the strip's layout or interaction.

## Current state

- `src/data/telemetry.ts`: `TelemetryProvider` interface (`sample`, `subscribe`, `start`, `stop`) and
  `SimulatedTelemetryProvider` that jitters CPU/GPU every 1.5 s. `CLUSTER_NODES` holds the four nodes
  (`raxxar`, `agx32`, `agx64`, `vmfarm`) with `cpu/gpu/mem/vram/temp/role`.
- `shell.ts:renderTelemetryStrip()` renders pills; the "sparkline" is 8 **static decorative bars**
  (`3 + ((k*3 + i*5) % 9)`), not history. `showClusterPopover()` shows CPU/GPU/MEM/TEMP + VRAM only —
  **no per-core loads, no running processes, no throttle state** (the conversation asked for these).
- `vmfarm` is the KVM/QEMU host (relevant later to F10).

## Target behavior

1. Implement `WebSocketTelemetryProvider` against `WS /ws/telemetry` (F01). The daemon aggregates
   node agents: `tegrastats` (Jetson/AGX), DCGM/NVML (CUDA GPUs), `/proc/stat` (host CPU/mem). It
   pushes a `ClusterSample[]` snapshot every 1–2 s.
2. Extend `ClusterSample` with optional detail: `cores: number[]`, `processes: [{name, pid, gpuMem?}]`,
   `throttled: boolean`, and a short rolling history per node for sparklines.
3. **Real sparklines:** the strip renders a rolling history (e.g. last N CPU/GPU samples) instead of
   static bars. Keep the 38 px height and pill footprint.
4. **Detail popover:** add per-core load bars, a running-process list, and thermal-throttle indicator,
   alongside the existing CPU/GPU/MEM/TEMP/VRAM. Keep click-to-open / click-outside-to-close.
5. Reconnect/backoff on socket drop (the interface's `start`/`stop` already accommodates this); show a
   stale/offline indicator per node rather than freezing silently.
6. When the daemon is absent, fall back to `SimulatedTelemetryProvider` unchanged (offline gate green).

## Contract / interface

- Keep `TelemetryProvider` unchanged; add `WebSocketTelemetryProvider` in `src/data/telemetry.ts`
  (or a sibling). Selection driven by daemon capability (`telemetry`).
- Extend `ClusterSample` additively (optional fields) so the simulated provider still type-checks.
- Config: node list/agent endpoints under config, not hardcoded; the four node ids stay stable.

## Acceptance criteria

1. With the daemon + agents up, pills show real CPU/GPU that match the nodes; sparklines reflect real
   recent history.
2. Clicking a pill shows per-core loads, running processes and throttle state in addition to the
   existing stats.
3. A socket drop shows an offline/stale state and reconnects with backoff; no console errors.
4. With the daemon stopped, the strip is identical to today (simulated), 38 smoke checks pass
   (including `telemetry strip is 38px` and `four cluster telemetry nodes`).
5. `npm run check` green offline; `tsc --noEmit` passes with the extended sample type.

## Verification

- Unit tests for history buffering, reconnect/backoff, and fallback selection.
- Smoke: daemon-absent strip unchanged; gated `--daemon` check that a live sample updates a pill and
  the popover lists cores/processes.
- `npm run check`, `git diff --check`.

## Out of scope / non-goals

- No change to strip height, node ids, or the pill/popover interaction model.
- No new view; telemetry stays shell chrome (ADR 0004).
- Do not remove the simulated provider.

## Left to the builder

Choose sparkline history length, the node-agent transport (direct WS vs daemon aggregation), and
process-list sampling cost. Keep the strip fast and local. Do not commit unless requested.