# F05 — Terminal: real PTY via xterm.js

- Date: 2026-11-23
- Status: proposed
- Source: Gemini conversation turn 1 ("bottom forth … terminal interface for user commands") and
  wiring roadmap item 2 (replace the simulated parser with xterm.js attached to a backend PTY —
  `portable-pty` in Tauri or Go `creack/pty` over WebSocket).
- Depends on: F01 (daemon seam).
- Ticket: "F05: real terminal PTY" — see ticket backlog.
- Invariants: ADR 0003 (no UI framework — xterm.js is a terminal widget, not a framework),
  ADR 0004 (terminal is a view), cockpit 75/25 split.

## Intent / why

The bottom terminal should become a real shell for the active repo's cwd, not a fixed command parser.
The conversation's cockpit commands (`cd`, `graph 3d`, `focus`, `studio`, `vm`) must keep working as
either shell builtins or an intercepted command layer.

## Current state

- `src/views/terminal.ts` is a simulated parser: `help`, `ls`, `cd <repo>`, `clear`, `studio`, `vm`,
  `graph 2d|3d`, `focus <name>`. These drive real workspace/repo changes via `ctx.setWorkspace` and
  the event bus. Output is appended to `#terminal-history`; input is a plain `<input>`.
- No xterm.js, no PTY, no arbitrary commands. `appendTerminalLine()` is reused by the shell for
  cross-view messages (`terminal:line`).

## Target behavior

1. The daemon spawns a PTY per session (`creack/pty`) at the active repo cwd and bridges it over
   `WS /ws/pty` (F01). Resize messages propagate (`SIGWINCH`).
2. The terminal view mounts **xterm.js** (`@xterm/xterm` + fit addon) when the daemon `pty` capability
   is present, wired to the WebSocket. It renders a real shell (bash/zsh) with full ANSI support.
3. **Cockpit command layer:** keep the conversation's convenience commands. Two acceptable designs
   (builder picks, documented): (a) intercept a leading `:` or a known verb before sending to the
   shell, or (b) install shell functions/aliases in the spawned session. `cd` must still re-scope the
   explorer/graph (emit `repo:switch`) — detect cwd changes from the shell (OSC 7 or a `pwd` hook).
4. When the daemon is absent, fall back to the **existing simulated parser** unchanged, so the offline
   gate stays green and the cockpit commands still work.
5. Switching repo/workspace updates the PTY cwd (or spawns a new session); `unmount` closes the PTY.

## Contract / interface

- Add `@xterm/xterm` (+ `@xterm/addon-fit`) as runtime deps. This is a widget library, not a UI
  framework; ADR 0003 is preserved. Build-time Tailwind unchanged.
- New `src/data/pty.ts` seam: `PtyProvider` (live WebSocket vs simulated fallback).
- WS messages: `{ type: 'data'|'resize'|'exit', … }`; binary-safe terminal data.
- Reuse `repo:switch`, `terminal:line`, `graph:mode` events for the command layer.

## Acceptance criteria

1. With the daemon up, the terminal is a real shell: `echo hi`, `ls -la`, pipes and ANSI colours work;
   resize fits the pane.
2. `cd <repo>` re-scopes explorer + graph; `graph 3d`, `studio`, `vm`, `focus <name>` still drive the
   UI (via the chosen command layer).
3. With the daemon stopped, the terminal is identical to today (simulated parser), 38 smoke checks pass.
4. Pane resize (splitter drag) refits xterm; workspace switch/unmount closes the PTY cleanly.
5. `npm run check` green offline; `tsc --noEmit` passes; bundle still has no external CDN.

## Verification

- Unit tests for the command-layer interception and the fallback selection.
- Smoke: daemon-absent simulated commands unchanged; gated `--daemon` check that a real `echo` round-trips.
- `npm run check`, `git diff --check`.

## Out of scope / non-goals

- No OpenCode TUI embedding here (that is F06's option B; this is the user shell).
- No change to the cockpit 75/25 ratio or the SplitContainer.
- Do not remove the simulated parser; it is the offline fallback.

## Left to the builder

Choose the command-layer design (intercept vs shell aliases), cwd-change detection (OSC 7 vs hook),
and shell selection. Keep xterm self-hosted (no CDN). Do not commit unless requested.