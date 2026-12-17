# ADR 0004: Six views, telemetry as shell chrome, inspector as a sub-component

- Status: Accepted
- Date: 2026-11-22

## Context

The prototype mixed shell furniture and pane content in one document. To make panes independently mountable and swappable we needed a clear boundary between "chrome that is always there" and "views that a workspace composes".

## Decision

Define six views — `file-explorer`, `graph`, `terminal`, `studio`, `vm`, `opencode` — each a `ViewDefinition` in `src/views/registry.ts` with `id`, `mount(container, ctx)`, `update?` and `unmount?`. The 38 px telemetry strip is shell chrome, not a view. The node inspector is a sub-component of the explorer/graph, not its own view. `ViewContext` supplies workspace/config, workspace/theme/reset actions and an event bus for cross-view signals.

## Consequences

- Workspaces compose views by name; adding a view means registering it, not editing a switch in the shell.
- Telemetry lives in one place and is driven by a provider interface (ADR 0006).
- Shared views (explorer, OpenCode) keep their state across workspace switches because only the center is remounted.
- The event bus is intentionally small; complex state would warrant a store later.
