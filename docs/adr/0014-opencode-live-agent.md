# ADR 0014: Live OpenCode pane through a loopback proxy

- Status: Accepted
- Date: 2026-11-24
- Implements: F06 / issue #9
- Invariants: ADR 0004 (OpenCode is a shared view), ADR 0005 (shared leaf stays mounted), ADR 0010 (optional loopback daemon), config truth (no hardcoded server address)

## Context

The right-hand pane renders canned keyword replies. The feature brief proposes connecting it to a local `opencode serve` instance via REST + SSE, with an embedded PTY as an alternative. The brief's endpoint and event names predate the installed OpenCode v2.3.2 API, so they cannot be wired literally.

## Decision

- Option A is the default: the browser reaches OpenCode only through the optional Go daemon at `/opencode/api/*`. A new `opencode.baseUrl` entry in `config/daemon.json` supplies the upstream origin; an empty value leaves the capability absent.
- `server/opencode.go` validates the configured origin as loopback-only HTTP(S), rejects credentials/query/fragment and non-origin paths, and uses `httputil.ReverseProxy` with `FlushInterval: -1` so SSE reaches the browser unmaterialised. The mux-wide CORS wrapper handles loopback preflights. `/health` gains the `opencode` capability only when an upstream is configured.
- The verified v2.3.2 contract is used: `POST /api/session` with `location.directory` for a cwd-scoped session, `POST /api/session/:id/prompt`, `GET /api/event` (SSE), `POST /api/session/:sid/permission/:rid/reply` and typed events `session.text.started|delta|ended`, `permission.asked`, `filesystem.changed`. The brief's `/session/:id/message` and `message.part.updated` names are stale.
- `src/data/opencode-client.ts` owns the `OpenCodeProvider` seam. A simulated provider keeps the offline behaviour byte-for-byte; the live provider is selected only when the daemon is available, advertises `opencode`, and a base URL is configured. No address is hardcoded in `src/`.
- Out-of-order text deltas are reassembled by `assistantMessageID` and numeric `ordinal` in `OpenCodeStreamAssembler`; parts are keyed per message so a later turn cannot erase an earlier one. Because `/api/event` is server-wide, events carrying a `sessionID` from another session are ignored; filesystem events have no session id and stay global. `permission.asked` renders approve/deny controls and replies using the event's own session id; `filesystem.changed` emits both the `file:edited` event bus message and a DOM `CustomEvent` for F08/F09.
- A repo switch re-scopes the live session by calling `ensureSession(state.cwd)`; the same cwd reuses one session. The shared pane stays mounted across workspace switches, so its scroll position survives.
- `npm run smoke:opencode` is a gated smoke: it builds the daemon, starts a recorded-SSE loopback stub plus the daemon with `config/daemon.opencode-smoke.json`, and runs `npm run smoke -- --daemon --opencode`. No model or provider credentials are involved.

## Consequences

- No xterm.js dependency and no PTY: Option B remains a future option only if the REST surface is unavailable.
- The browser never learns the upstream address; loopback CORS and origin validation keep the no-auth posture local.
- The canned offline replies remain the fallback and the offline gate is unchanged at 48 checks; the daemon gate stays at 61 and the new gated OpenCode run reports 68.
- A model-backed round trip is not part of the gate; the recorded fixture proves the browser/proxy/event path, while real prompts are exercised manually against the configured server.
