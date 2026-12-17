# Cockpit Layout, Spacing and Menu Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the collapsed terminal/graph panes and make cockpit headers, spacing, menus and narrow-container behaviour reliable, with a regression test that catches an invisible pane.

**Architecture:** Keep the existing config-driven three-pane shell. Remove the prototype `<main>` nested inside `section#pane-center` so `centerBody` regains its height; centralise header/badge spacing in CSS component classes; add container queries with relative widths; give Settings and the mode switcher real menu semantics; pin geometry in the CDP smoke harness.

**Tech Stack:** TypeScript, Vite, Tailwind CSS, Node `node:test` + `tsx`, Chromium CDP smoke harness. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-22-cockpit-layout-menu-design.md`

## Global Constraints

- Preserve 18/50/32 outer split, 75/25 center split, 38px telemetry strip, and `cockpit`/`studio`/`vm` workspace and view ids.
- Keep every `data-workspace` attribute and its click behaviour; smoke and Shell APIs depend on them.
- No UI framework, no new dependency, no MCP, no auth, no external service.
- `src/views/markup.ts` is hand-maintained; `scripts/extract-markup.py` must keep refusing to overwrite it.
- No hardcoded endpoint address in `src/`, `config/` or `scripts/`; office endpoints stay in `config/office.json` plus `rls-ui:config`.
- Work in place on `feat/arm-collabora-office`; preserve all existing uncommitted ARM Collabora work.
- Commits are suspended until explicitly requested; record TDD evidence in `.superpowers/sdd/2026-11-22-arm-collabora-office/progress.md`.

## Review Focus

- **Narrow embedded viewport (~900x600):** panes must stay non-zero with no horizontal overflow → Task 3 smoke check at 900x600.
- **Workspace switching after resize:** studio/vm/cockpit must still mount and switch → Task 3 smoke check re-runs `modes` at narrow width.
- **Settings menu keyboard contract:** Escape must close and `aria-expanded` must track state → Task 3 smoke check dispatches Escape.
- **Duplicate DOM ids after deleting dead markup:** no `id="..."` may repeat across exported markup strings → Task 2 static test.
- **Invalid Tailwind utilities reintroduced:** `py-0.2` and ad-hoc header heights must stay absent → Task 2 static test.

---

### Task 1: Geometry regression and center split restoration

**Files:**
- Modify: `scripts/smoke.mjs` (state evaluate around lines 319-343)
- Modify: `src/views/markup.ts` (`centerHeaderMarkup` lines 105-159; delete `graphMarkup` lines 161-223)
- Test: `scripts/smoke.mjs` (self-checking)

**Interfaces:**
- Consumes: `window.__RLS_READY__`, `window.__RLS__.workspace()`, existing `evaluate` helper in `scripts/smoke.mjs`.
- Produces: `centerHeaderMarkup` as a header bar only — no `id="pane-center"`, no `h-full`, no inline `width`. `shell.ts` is the sole owner of `section#pane-center` and `centerBody`. `graphMarkup` is no longer exported.

- [ ] **Step 1: Add failing geometry checks to the smoke harness**

In `scripts/smoke.mjs`, issue `Emulation.setDeviceMetricsOverride` for 1600x900 before `Page.navigate`. Extend the `state` evaluate with `paneCenterCount`, the `getBoundingClientRect()` of `[data-split="cockpit-center"]`, `#pane-graph` and `#pane-terminal`, and `viewport: { w: innerWidth, h: innerHeight }`. Add five `check(...)` calls: exactly one `#pane-center`; center split `height > 0`; graph `width > 0 && height > 0`; terminal `width > 0 && height > 0`; both graph and terminal rects inside the viewport.

- [ ] **Step 2: Run the checks against the current build and confirm they fail**

Run: `npm run build && npm run smoke`
Expected: FAIL with `pane-terminal` and `pane-graph` zero height / `y=900` outside the 900px viewport, and center split height 0.

- [ ] **Step 3: Reduce `centerHeaderMarkup` to the header bar**

Replace the `<main id="pane-center" style="width: 50%;" class="h-full flex flex-col min-w-[240px] overflow-hidden">` wrapper with a single `<div class="pane-header flex items-center justify-between shrink-0">`. Keep every descendant id, `data-workspace`, `data-studio-mode`, control and label byte-for-byte; only the wrapper tag, id, inline width and `h-full` change.

- [ ] **Step 4: Delete dead prototype markup and fix the file header**

Remove the unused `graphMarkup` export entirely. Change the two-line header comment to state the file is hand-maintained and must not be regenerated from `docs/prototype/index.html`.

- [ ] **Step 5: Run the smoke harness and confirm the geometry checks pass**

Run: `npm run build && npm run smoke`
Expected: PASS with the five new checks green and all 25 existing checks still green.

### Task 2: Unified pane header and badge spacing

**Files:**
- Modify: `src/styles/main.css`
- Modify: `src/views/markup.ts` (file-explorer, center, terminal, studio, office and OpenCode header bars; two badges)
- Create: `tests/layout-markup.test.ts`

**Interfaces:**
- Consumes: exported markup strings from `src/views/markup.ts`.
- Produces: CSS component classes `.pane-header`, `.pane-subheader`, `.rls-badge`, `.pane-tools` in `@layer components`; `pane-header` applied to all six pane header bars.

- [ ] **Step 1: Write the failing static test**

Create `tests/layout-markup.test.ts` using `node:test`/`node:assert`. Add `source` read from `src/views/markup.ts` and `allMarkup` as the join of `headerMarkup`, `centerHeaderMarkup`, `fileExplorerMarkup`, `graphPaneMarkup`, `terminalPaneMarkup`, `studioMarkup`, `officeMarkup`, `openCodeMarkup`. Assert: `source` does not contain `py-0.2`; each of the six pane header strings contains `pane-header`; `allMarkup` has no duplicate `id="..."` value.

- [ ] **Step 2: Run it and verify it fails**

Run: `npx tsx --test tests/layout-markup.test.ts`
Expected: FAIL — `py-0.2` present, no `pane-header` classes, duplicate ids.

- [ ] **Step 3: Add the shared CSS component classes**

In `src/styles/main.css` add `@layer components` definitions: `.pane-header` (height 32px, `padding: 0 12px`, bottom border, flex, centre-aligned, `justify-content: space-between`, `gap: 8px`, `flex-shrink: 0`); `.pane-subheader` (compact toolbar row); `.rls-badge` (`padding: 2px 6px`, small radius, 10px font); `.pane-tools` (`display: flex`, `gap: 6px`). Use existing theme tokens.

- [ ] **Step 4: Apply the classes and remove ad-hoc spacing**

Add `pane-header` to the six header bars listed in Step 1; remove conflicting `h-7`, `h-8`, `px-2.5`, `px-3` from those bars only. Replace both `py-0.2` badges with `rls-badge`. Leave all ids, labels and event hooks unchanged.

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `npx tsx --test tests/layout-markup.test.ts && npm test`
Expected: PASS, duplicate-id assertion clean.

### Task 3: Container-relative layout and menu semantics

**Files:**
- Modify: `src/styles/main.css`
- Modify: `src/views/markup.ts` (three pane asides, center mode switcher)
- Modify: `src/shell.ts` (Settings trigger and panel)
- Modify: `tests/layout-markup.test.ts`
- Modify: `scripts/smoke.mjs` (narrow-viewport block)

**Interfaces:**
- Consumes: `.pane-header` from Task 2; `settings` panel and `settingsButton` locals in `createShell`.
- Produces: `#workspace-container` as a size container; mode switcher as `role="tablist"` with `role="tab"` children; Settings trigger with `aria-haspopup`/`aria-expanded` and Escape/click-outside close.

- [ ] **Step 1: Extend the failing static tests**

In `tests/layout-markup.test.ts` assert: no `min-w-[120px]`, `min-w-[200px]` or `min-w-[240px]` in `source`; `centerHeaderMarkup` contains `role="tablist"` and `role="tab"`; `src/styles/main.css` source contains `container-type: inline-size` and `@container`; `src/shell.ts` source contains `aria-haspopup`, `aria-expanded` and `Escape`.

- [ ] **Step 2: Run them and verify they fail**

Run: `npx tsx --test tests/layout-markup.test.ts`
Expected: FAIL on all four assertions.

- [ ] **Step 3: Add container rules and relative widths**

In `main.css`, set `#workspace-container { container-type: inline-size; }`. Add `@container (max-width: 900px)` to hide `#layout-ratio-indicator`, telemetry detail text, the `zsh · utf-8` label and long document names, and `@container (max-width: 600px)` to reduce `.pane-header` padding and let the mode switcher scroll horizontally. In `markup.ts`, replace the three fixed `min-w-[...]` values with `min-w-0`; add `role="tablist"` to the mode switcher div and `role="tab"` to its three buttons.

- [ ] **Step 4: Make Settings a real menu**

In `shell.ts`, add `max-w-[calc(100vw-1rem)] max-h-[calc(100vh-3rem)] overflow-y-auto` to the panel. Give `settingsButton` `aria-haspopup="dialog"` and `aria-expanded`, toggle the attribute with the panel, focus the panel on open, close on Escape and on a click outside panel/button. Keep the existing toggle click behaviour.

- [ ] **Step 5: Add narrow-viewport smoke checks**

In `scripts/smoke.mjs`, after the desktop checks set `Emulation.setDeviceMetricsOverride` to 900x600, navigate again, wait for `__RLS_READY__`, and check: no horizontal document overflow (`scrollWidth <= clientWidth`); graph and terminal still non-zero; `aria-haspopup="dialog"` present on the Settings trigger; Escape closes the panel; re-running `window.__RLS__.setWorkspace('vm')` then `'cockpit'` still mounts the right view.

- [ ] **Step 6: Run all tests and typecheck**

Run: `npx tsx --test tests/layout-markup.test.ts && npm test && npx tsc --noEmit && npm run check`
Expected: PASS; note the new smoke check count for Task 4.

### Task 4: Final gates and documentation counts

**Files:**
- Modify: `README.md`, `docs/spec.md` (check counts and container/menu notes only)

**Interfaces:**
- Consumes: real check totals from Task 1 and Task 3 smoke output.

- [ ] **Step 1: Run every gate and capture output**

Run: `npm test`, `npx tsc --noEmit`, `npm run build`, `npm run check`, `RLS_OFFICE_BASE_URL=http://192.168.178.21:9980 RLS_WOPI_BASE_URL=http://192.168.178.21:8090 npm run smoke:collab`, `grep -rilE 'genoffice|mcp|novnc|100\.112\.24\.80|3093|6080' --exclude-dir=node_modules --exclude-dir=.git .`, `git diff --check`.
Expected: all green; residue allow-list unchanged from Task 4.2 of the ARM plan.

- [ ] **Step 2: Update documented counts and notes**

Set the offline and collab check counts in `README.md` and `docs/spec.md` to the real totals from Step 1; add one plain sentence describing container-relative panes and menu behaviour. Do not change any endpoint values.

- [ ] **Step 3: Record evidence**

Append the commands and results to the SDD ledger. Do not commit.
