# Cockpit layout, spacing and menu design — 2026-11-22

Status: implemented prior art; decision recorded in `reallife-spark/rls-ui#17` (closed).

## Intent

Fix the invisible terminal, correct cramped pane headers/items, and make the cockpit
behave properly when embedded in a container and driven from menus. Working in place on
`feat/arm-collabora-office`; no commit until requested.

## Evidence

CDP probe at 1600x900 against the served build:

- `cockpit-center` split: `800x0` at `y=900`; `pane-graph` and `pane-terminal` both
  `h=0`. The 25-check smoke passes because it asserts view presence, not geometry.
- `createShell` builds `<section id="pane-center">` then inserts `centerHeaderMarkup`,
  which is still the prototype's `<main id="pane-center" style="width:50%"
  class="h-full flex flex-col">`. Its `h-full` consumes the whole 862px column, so
  `centerBody` collapses to zero.
- `py-0.2` (invalid Tailwind) on the node-inspector and OpenCode badges removes their
  vertical padding.
- Header rhythm varies: `h-7`/`h-8`, `px-2.5`/`px-3`.
- Fixed `min-w-[120px]`, `[200px]`, `[240px]` floors; no container queries.
- Dead `graphMarkup` duplicates 13 IDs. Settings is a fixed 330px float with no
  keyboard/ARIA menu contract.

## Goals

1. Terminal and graph render at non-zero size inside the viewport at desktop and
   narrow widths.
2. One consistent header/item rhythm across all panes.
3. Menus are discoverable and keyboard-usable; the UI degrades cleanly in a small
   embedded viewport.
4. A regression test fails if either center pane collapses again.

## Non-goals / anti-goals

- Do not change 18/50/32, 75/25, the 38px telemetry strip, or the `cockpit`/`studio`/
  `vm` workspace ids and `data-workspace` hooks.
- Do not introduce a UI framework, auth, MCP, or any external service.
- Do not redesign into a top-menu kiosk; that violates the layout invariants.
- Do not touch the ARM Collabora/WOPI stack or the pending two-browser gate.

## Approaches

- **A. Fix in place (chosen).** Keep the three-pane shell; correct the nesting, unify
  spacing with shared CSS component classes, add container queries and proper menu
  behaviour, and add geometry assertions. Bounded change, preserves all invariants.
- **B. Compact kiosk mode.** Top menu bar plus collapsible/stacking panes. Better at
  very narrow widths, but breaks the fixed ratios and smoke contract, and is a much
  larger change than the reported problem warrants.
- **C. Bug-only fix.** Remove the nested `<main>` and stop. Restores the terminal but
  leaves spacing and menu complaints untouched.

## Design

### Root cause fix

- Reduce `centerHeaderMarkup` to the header bar only: a single `<div class="pane-header
  ...">`, with no `id="pane-center"`, no inline `width`, and no `h-full`. `shell.ts`
  remains the sole owner of `section#pane-center` and `centerBody`.
- Delete unused `graphMarkup` from `markup.ts`; keep `graphPaneMarkup` and
  `terminalPaneMarkup` as the two leaf markups. Update the stale "generated from
  prototype" header comment to say the file is hand-maintained.

### Spacing

- Add `@layer components` utilities in `src/styles/main.css`: `.pane-header` (32px
  tall, 12px inline padding, bottom border, 8px item gap), `.pane-subheader`,
  `.rls-badge` (includes the missing vertical padding), `.pane-tools` (gap 6px).
- Apply those classes to the file-explorer, center, studio, office, terminal and
  OpenCode headers/badges; remove the ad-hoc `h-7`/`h-8`, `px-2.5`/`px-3` variants on
  those bars. Replace both `py-0.2` uses with the badge class.

### Container friendliness

- Replace fixed `min-w-[120px|200px|240px]` with `min-w-0` so the configured ratios
  govern width; keep `overflow-hidden` and `min-h-0` on flex ancestors.
- Make `#workspace-container` a container (`container-type: inline-size`) and add
  `@container` rules: below ~900px hide the layout-ratio indicator, telemetry detail
  text, `zsh · utf-8` and long document names; below ~600px let the mode switcher
  scroll horizontally and shrink header padding.
- Settings panel: `max-w-[calc(100vw-1rem)]`, `max-h-[calc(100vh-3rem)] overflow-y-auto`.

### Menus

- Give the Settings trigger `aria-haspopup="dialog"`, `aria-expanded`, Escape to close,
  click-outside to close, and focus the panel on open.
- Mark the mode switcher `role="tablist"` with `role="tab"` and arrow-key navigation;
  keep every `data-workspace` attribute and click behaviour intact.
- Keep `title` on icon-only buttons.

### Verification

- Extend `scripts/smoke.mjs` with geometry checks: `#pane-terminal` and `#pane-graph`
  have non-zero width/height and lie within the viewport, `cockpit-center` has
  height > 0, and only one `#pane-center` exists. Run at 1600x900 and 900x600.
- Keep existing checks and Workspace switch checks green; rerun `npm test`,
  `npx tsc --noEmit`, `npm run check`, gated collab smoke, `git diff --check`.
- Confirm no duplicate ids in `markup.ts` and no `py-0.2` remains.

## Left to the builder

Implement approach A exactly as above; choose exact Tailwind class ordering to match
surrounding markup. No new dependencies. Do not commit.
