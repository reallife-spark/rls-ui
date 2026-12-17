# ADR 0005: Center modes become three named workspaces

- Status: Accepted
- Date: 2026-11-22

## Context

In the prototype all three center modes (graph/terminal, studio, VM) existed in one DOM and `setCenterMode` toggled visibility. That kept four splitters present at all times but coupled unrelated content and made the workspace tree unable to express "what is open right now".

## Decision

Represent the three center modes as named workspaces — `cockpit`, `studio`, `vm` — in `config/workspaces.json`, with `active: cockpit`. Header mode buttons switch the active workspace. The `file-explorer` and `opencode` leaves are marked `shared` and stay mounted; switching replaces only the center subtree. Consequently the cockpit has three config-driven splitters (two outer, one graph/terminal) and the studio has its own doc/preview splitter inside its view.

## Consequences

- The active workspace is config data and can be persisted per browser.
- The smoke test asserts three splitters in cockpit and the studio's own splitter after switching, rather than the prototype's four-always-present count.
- Shared side panes preserve their scroll/focus state across mode changes.
- A mode switch now remounts the center, so view `unmount` hooks (e.g. graph event unsubscription) must be correct.
