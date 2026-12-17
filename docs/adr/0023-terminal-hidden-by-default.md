# ADR 0023: Terminal hidden by default with a collapsible cockpit drawer

- Status: Accepted
- Date: 2026-11-30
- Implements: wayfinder map `reallife-spark/home#44`, ticket `reallife-spark/home#50`
- Invariants: ADR 0016 (real terminal PTY), ADR 0005 (shared leaf stays mounted), ADR 0021 (OpenCode Desktop pane), config truth, `rls-ui:config` overrides

## Context

The cockpit center is a vertical split: graph 75% / terminal 25%, with the terminal mounted by default. The owner wants the terminal window hidden by default, with a way to show it, without losing the terminal function. The embedded OpenCode Desktop tab has its own terminal; ADR 0021 already requires that pane to open on a session view, never a terminal.

## Decision

- The cockpit terminal becomes a **collapsible bottom drawer**. It is collapsed by default; the graph fills the center. Expanding restores the existing 75/25 split and the terminal leaf.
- The split config stays valid when open. Collapse is a UI-level drawer state, not a `[1, 0]` split ratio, so the configured limits are never violated.
- A **Terminal** control in the cockpit center header expands/collapses the drawer, with `Ctrl+``/`Cmd+`` as the keyboard toggle. A thin collapsed status bar shows that a shell exists and its state; clicking it expands the drawer.
- Collapsing hides the terminal without unmounting or disposing the PTY provider. The shared socket, shell and scrollback survive; expanding reattaches to the same shell. This preserves a running command.
- Persistence: `cockpit.terminalOpen` defaults to `false` in the cockpit workspace. It is stored through the existing `rls-ui:config` override path, per workspace. **Reset to repo default** closes it. Existing explicit overrides win; there is no one-time forced migration.
- The embedded OpenCode Desktop terminal is left to the embedded UI. The pane opens on a session view, never a terminal; do not force-hide the UI's terminal with CSS/JS. Revisit only if the embedded UI auto-opens a terminal on load.
- Acceptance: hidden by default; one click or shortcut to show; the state persists across reload and workspace switches; the same shell survives a hide/show; the offline simulated terminal still works when shown; no terminal function is lost.

## Consequences

- One new persisted cockpit preference; no new terminal transport and no change to the PTY frame protocol.
- The terminal leaf remains in the workspace tree but is not mounted while collapsed; the existing shared-provider teardown rules still apply.
- Tests can assert the default, the toggle, the persisted override, the same-shell reattach and the offline simulated path. The visual drawer animation is a human check.
- The OpenCode Desktop tab is unaffected; its terminal remains a user action inside the embedded UI.
