# F06 — OpenCode pane: live agent (REST + SSE)

- Date: 2026-11-23
- Status: proposed
- Source: Gemini conversation turn 1 (always-visible OpenCode pane, synchronized cwd) and the
  "How to Connect the Right-Hand Pane" section — Option A (native API + SSE, recommended) and
  Option B (embedded TUI via PTY); wiring roadmap item 1.
- Depends on: F01 (daemon seam). Enables F08 (Studio diffs) and F09 (office loop).
- Ticket: "F06: live OpenCode pane" — see ticket backlog.
- Invariants: ADR 0004 (opencode is a shared view), ADR 0005 (shared leaf stays mounted),
  config truth (no hardcoded server address).

## Intent / why

The right 32% pane is the product's always-visible AI, but it currently returns canned keyword
replies. This track connects it to a real local OpenCode server so prompts, streaming responses,
permission requests and file-edit events are live — and so a file edit can hot-reload Studio (F08)
and drive the office surface (F09).

## Current state

- `src/views/opencode.ts`: `runOpenCodePrompt()` matches keywords (`doc`, `ui`, `vm`, `graph`) and
  returns hardcoded strings after 450 ms; dispatches `rls:doc-edit` / `rls:ui-mutation`. Prompt form +
  quick-prompt buttons + cwd/focus badges are built. `addOpenCodeMessage()` renders user/assistant rows.
- No network connection; no session; no streaming; no permission handling.
- The shell listens for `rls:message`, `rls:doc-edit`, `rls:ui-mutation` (`shell.ts:335-344`).

## Target behavior

1. **Primary: Option A (REST + SSE).** The daemon proxies the local OpenCode server
   (`opencode serve --port 4096`) at `/opencode/*` (F01), preserving SSE. The pane:
   - creates/reuses a session scoped to the active repo cwd;
   - posts prompts to `POST /session/:id/message`;
   - subscribes to `GET /event` (SSE) and renders streaming `message.part.updated` increments;
   - surfaces `permission.asked` with approve/deny controls;
   - on file-edit events, emits `file:edited` so Studio (F08) hot-reloads and the office loop (F09)
     can react.
   > The exact endpoint/event names must be confirmed against the installed OpenCode version
   > (use the `opencode` skill / server docs) before wiring; the conversation's names are the baseline.
2. **Alternative: Option B (embedded TUI).** Spawn the `opencode` CLI in an xterm.js PTY (reuse F05)
   at the active cwd. Offer this as a config-selectable mode if Option A's API is unavailable.
3. cwd/focus badges stay synchronized with the explorer/graph (`state.cwd`, `state.focusFile`); a
   repo switch re-scopes the session context.
4. When the daemon/OpenCode is absent, fall back to the **existing simulated replies** unchanged so
   the offline gate stays green.
5. Quick prompts remain; they now send real prompts. The existing `rls:doc-edit` / `rls:ui-mutation`
   hooks are preserved as the bridge to Studio until F08/F09 replace them with real events.

## Contract / interface

- New `src/data/opencode-client.ts` seam: `OpenCodeProvider` (live REST+SSE vs simulated fallback).
- Config: OpenCode server URL under the `daemon`/`opencode` config section (no hardcoded address).
- Events: add `opencode:stream`, `opencode:permission`, `file:edited`; keep `rls:message`,
  `rls:doc-edit`, `rls:ui-mutation`.
- The pane keeps its `ViewDefinition` contract and shared-leaf behaviour.

## Acceptance criteria

1. With OpenCode running and the daemon proxying it, a prompt produces a real streamed response in
   the pane; the session cwd matches the active repo.
2. A permission request renders approve/deny and the decision reaches the server.
3. A file edit by the agent emits `file:edited` (consumed by F08/F09).
4. With no daemon/OpenCode, the pane is identical to today (canned replies), 38 smoke checks pass.
5. Repo switch updates cwd/focus badges and session context; the shared pane keeps scroll across
   workspace switches.
6. `npm run check` green offline; no hardcoded server address in `src/`.

## Verification

- Unit tests for the provider fallback and SSE part-assembly.
- Smoke: daemon-absent canned replies unchanged; gated `--opencode` check that a prompt round-trips
  against a live server (or a recorded SSE fixture).
- `npm run check`, `git diff --check`.

## Out of scope / non-goals

- No Studio file-backing here (F08) and no office write-loop here (F09); this track only emits the
  events they consume.
- Do not remove the simulated fallback.
- No change to the shared-leaf mounting or the 32% width.

## Left to the builder

Confirm the live OpenCode API surface; choose Option A vs B default; design permission UI and
streaming render. Keep the pane framework-free. Do not commit unless requested.