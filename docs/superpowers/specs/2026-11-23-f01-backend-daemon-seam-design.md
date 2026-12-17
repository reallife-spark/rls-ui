# F01 — Backend daemon seam (lightweight Go daemon in `rls-ui`)

- Date: 2026-11-23
- Status: proposed
- Source: Gemini conversation wiring roadmap (`docs/conversation.md`, "Wiring Roadmap" and
  "Engineering boundary"); `AGENTS.md` engineering boundary.
- Depends on: none (this is the prerequisite for F02, F03, F05, F06, F07, F08, F09).
- Ticket: "F01: backend daemon seam" — see ticket backlog.
- Invariants: ADR 0002 (config source of truth), ADR 0003 (framework-free frontend),
  ADR 0006 (provider seams), ADR 0009 (private-bind, no-auth posture).

## Intent / why

Every "live" feature in the conversation needs a backend that does not exist yet: filesystem
indexing, PTY spawning, telemetry ingestion, and OpenCode API proxying. Today the frontend is
entirely self-contained and mocked. This track introduces **one** lightweight Go daemon that
owns those seams, so the individual feature tracks (F02–F09) plug into a shared transport,
config and security model instead of each inventing their own.

The frontend stays framework-free and fast (ADR 0003). The daemon is a separate process the
frontend talks to over loopback HTTP/WebSocket. It is **optional**: with no daemon running,
the UI must behave exactly as it does today (mock data), so `npm run check` stays offline-green.

## Current state

- No backend exists in the repo. `AGENTS.md` names the boundary: "a lightweight Go daemon or
  Tauri v2 for filesystem indexing, PTY spawning, telemetry ingestion and OpenCode API
  proxying."
- The only live external service is the office bridge (`deploy/office/`, Python WOPI host +
  Collabora), which is a useful precedent for config, private-bind and graceful degradation.
- Provider seams already exist on the frontend: `TelemetryProvider` (`src/data/telemetry.ts`),
  the office data module (`src/data/office.ts`), and the mock repo registry
  (`src/data/repositories.ts`). These are the drop-in points.

## Target behavior

1. A new Go module lives in `rls-ui` (proposed `server/`, own `go.mod`, module path
   `github.com/reallife-spark/rls-ui/server`). It builds to a single static binary.
2. The daemon binds **loopback only** by default (`127.0.0.1:<port>`), mirroring the office
   bridge's private-interface posture. No auth layer in phase 1; the security boundary is the
   loopback/private bind. Do not add a credential file.
3. It exposes a small, versioned surface that the feature tracks extend:
   - `GET /health` → `{ ok, version, capabilities[] }`.
   - `GET /api/repos` and `GET /api/repos/:id/tree` → filesystem index (F02).
   - `GET /api/repos/:id/graph` → `{ nodes, links }` (F03).
   - `WS /ws/pty` → terminal PTY sessions (F05).
   - `WS /ws/telemetry` → cluster metric stream (F07).
   - `ANY /opencode/*` → reverse proxy to the local OpenCode server, preserving SSE (F06).
   - `GET /api/files/:repo/*path` and `WS /ws/files` → file read + change events (F08).
   This spec fixes the **transport, config and degradation contract**; each endpoint's payload
   is specified in its own feature track.
4. Frontend gains a single `DaemonClient` seam (`src/data/daemon.ts`) that:
   - reads its base URL from config (see below), never a hardcoded address;
   - probes `GET /health` on startup and exposes `available: boolean` + `capabilities`;
   - on absence/timeout, returns "unavailable" so each view falls back to its existing mock.
5. Config: add a `daemon` section to the config model (`config/daemon.json` checked-in empty
   default, overridable via `rls-ui:config`), e.g.
   `{ "daemon": { "baseUrl": "", "enabled": false } }`. Empty/disabled = mock mode. This follows
   the office pattern (`config/office.json` + Settings inputs). Add Settings inputs for the
   daemon URL, labelled, with the same "reload to apply" behaviour as office.
6. The daemon is **not** required by `npm run check`, `npm run build`, or the static deploy.
   It is a separate run target (e.g. `go run ./server` or a documented `npm run daemon` wrapper).

## Contract / interface

- Transport: HTTP + WebSocket on one loopback port. JSON messages. SSE preserved for the
  OpenCode proxy. All endpoints namespaced so feature tracks can add without collision.
- Capability negotiation: `/health.capabilities` lists which seams are live (e.g.
  `["fs","graph","pty","telemetry","opencode","files"]`). The frontend enables a live view only
  when its capability is present; otherwise mock. This lets partial daemons work.
- Error model: non-2xx with `{ error: string }`; the frontend shows a non-fatal status and keeps
  the mock path. Never throw the whole shell.
- Config keys are the single source of truth; no host/port literal in `src/`.

## Acceptance criteria

1. `server/` builds with `go build ./...` and runs, binding loopback only; `GET /health` returns
   ok + a capability list.
2. With the daemon stopped, the app is byte-for-byte behaviourally identical to today: all 38
   smoke checks pass, no console errors, mock data everywhere.
3. With `daemon.baseUrl` set and the daemon up, `DaemonClient.available` is true and capabilities
   are exposed; a Settings input edits the URL and persists to `rls-ui:config`.
4. No hardcoded daemon address in `src/`; `config/daemon.json` is the checked-in default.
5. `npm run check` stays green offline; `tsc --noEmit` passes with the new `daemon` config type.
6. A smoke assertion covers: daemon-absent fallback, and (gated, daemon present) `/health`
   capability negotiation.

## Verification

- Add `tests/daemon.test.ts` for the client's availability/fallback logic (mock fetch).
- Extend `scripts/smoke.mjs` with a daemon-absent assertion; add a gated `--daemon` mode later
  tracks can reuse.
- `go vet ./...` and `go build ./...` in `server/`.
- Run `npm run check`, `git diff --check`.

## Out of scope / non-goals

- No auth/TLS layer in phase 1 (loopback/private bind is the boundary, per office precedent).
- No Tauri/Electron shell; no framework migration.
- No change to the office bridge (it stays a separate service).
- Do not implement the feature endpoints here beyond `/health` + the capability scaffold;
  F02–F09 own their payloads.

## Left to the builder

Choose the exact port default and directory name (`server/` proposed), the Go WebSocket library
(`nhooyr.io/websocket` or `gorilla/websocket`), and the `DaemonClient` fallback timing. Keep the
daemon optional and the offline gate green. Do not commit unless requested.