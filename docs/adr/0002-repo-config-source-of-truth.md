# ADR 0002: Checked-in config is the runtime source of truth

- Status: Accepted
- Date: 2026-11-22

## Context

The prototype kept all state in JS globals, so a browser session was the only definition of "how the UI looks". We want fast local tweaks but also a reviewable, reproducible default that survives cache clears and can ship with the static build.

## Decision

`config/workspaces.json`, `config/theme.json` and `config/snippets/` are the runtime baseline, imported by the build. `src/persistence.ts` deep-merges a partial `localStorage` override (key `rls-ui:config`) over that baseline; arrays are replaced wholesale. A **Reset to repo default** action drops overrides. The Settings panel edits layout/theme/snippets only — view source is never edited in the app.

## Consequences

- Every checkout starts from the same reviewed layout; local changes are explicit and reversible.
- Deep merge means an override can change one theme token without restating the palette.
- Overrides are browser-local and invisible to other users until saved to the repo (see ADR 0007).
- The reset action must re-apply the base theme synchronously, not just clear storage — enforced by a smoke assertion.
