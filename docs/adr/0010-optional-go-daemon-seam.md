# ADR 0010: Optional loopback Go daemon seam

> Hosted multi-user mode is added by ADR 0021. The loopback no-auth posture in this
> ADR remains the default for `auth.mode=none`.

- Status: Accepted
- Date: 2026-11-24
- Implements: F01 / issue #4
- Invariants: ADR 0002 (config source of truth), ADR 0003 (framework-free frontend), ADR 0006 (provider seams), ADR 0009 (private-bind, no-auth posture)

## Context

Every live-wiring track needs a backend for filesystem indexing, PTY sessions, telemetry and the OpenCode proxy. The UI is a framework-free Vite + TypeScript app that renders locally and must stay green offline (`npm run check` runs headless smoke with no services). The office bridge is a separate Python/WOPI service and is not a general backend. Browsers execute JavaScript, so any browser-side seam needs at least a small JS/TS client regardless of backend language.

## Decision

- Add one optional Go module in `server/`, built as a single static binary with the standard library only for F01 (`CGO_ENABLED=0 go build -trimpath`). It binds `127.0.0.1:8787` by default, overridable by `-addr` or `RLS_DAEMON_ADDR`; loopback literals are allowed and hostnames must resolve solely to loopback addresses before the bind is accepted.
- The daemon exposes only `GET /health` in F01: `{ ok, version, capabilities }`, with an empty capability list. F02–F09 add names as their endpoints land. An `http.Server` with `ReadHeaderTimeout` bounds slow headers.
- Loopback browser origins are granted CORS by a mux-wide middleware; other origins get no grant and every response carries `Vary: Origin` so caches cannot cross origins. No auth layer, credential file or TLS in phase 1 — the private bind is the boundary.
- Browser integration stays minimal: `config/daemon.json` is the checked-in default, `rls-ui:config` holds overrides, and `src/data/daemon.ts` probes health and reports `available`/`capabilities`. Disabled or empty base URL means no network call and mock data everywhere.
- Python remains the office bridge language. No Go/WASM frontend, no framework migration, no change to office.

## Consequences

- The static build and offline smoke need no Go runtime; the daemon is a separate run target.
- A live browser on a different loopback port can read `/health` without a proxy; a remote page cannot.
- Capability negotiation is honest: an unimplemented seam is never advertised as live.
- Later tracks extend one transport, config and degradation contract instead of inventing their own.
