# Responsive Bounded-Flex Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` (native) or `superpowers:subagent-driven-development`. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** make every `rls-ui` pane fill its container and resize cleanly from 1600px down to a 390px phone without horizontal page scroll or vertical-letter wrapping.

**Architecture:** keep the config-driven split tree and drag ratios, but replace fixed percentage sizing with `flex: <ratio> 1 0%`, add min-size clamps and internal scrolling, stack the root split vertically below 768px, and observe the graph wrapper so the canvas backing store follows layout changes.

**Tech Stack:** TypeScript, Vite, Tailwind CSS, headless-Chromium smoke harness, CDP `Emulation.setDeviceMetricsOverride`, Gitea-hosted `rls-ui`.

**Spec:** approved design in conversation, 2026-11-28 "bounded-flex responsive workspace". No separate spec file was created in Plan mode.

## Global Constraints

- Base worktree: `/tmp/opencode/rls-ui-responsive-workspace`, branch `responsive-workspace` from pushed `origin/gitea-forge-window` (`45db3f9`).
- Mobile breakpoint: `max-width: 768px`; stack vertically, hide root splitters.
- Desktop minimums: left pane `180px`, right pane `220px`; graph `180px`, terminal `140px`.
- Preserve 18/50/32 at 1600x900 and all existing drag/persistence behaviour.
- No changes to `config/workspaces.json`, nginx, TLS, WireGuard, Gitea, or rls-mobile.
- Do not commit and do not push to GitHub. No push unless explicitly requested.
- Deploy target remains `/var/www/spark/ui/`; static alias at `https://real-life.dev/ui/`.

## Review Focus

- **390px side-by-side squeeze** -> phone smoke asserts root stack, 100% pane widths, hidden root splitters, no horizontal overflow. Task 2.
- **Long unbroken OpenCode tokens** -> smoke asserts `overflow-x: auto` on the stream and `overflow-wrap: anywhere` on message text. Task 2.
- **Stale graph canvas after resize** -> smoke asserts canvas backing-store dimensions after 1000px and 1920px resize. Task 3.
- **Drag-ratio/persistence regression** -> unit test pins `applyRatio()` to `flex`, and existing 1600px smoke still asserts 18/50/32. Task 1.
- **Deployed stale bundle or Gitea regression** -> deployed smoke plus `/ui/` 200, asset 200, `/gitea/` 200, git smart HTTP 403. Task 4.

---

### Task 1: Flexible split sizing

**Files:**
- Create: `tests/split-container.test.ts`
- Modify: `src/split-container.ts`

**Interfaces:**
- Consumes: existing `applyRatio(wrapper: HTMLElement, ratio: number, direction: SplitNode['direction']): void`.
- Produces: wrappers styled with `flex: <ratio> 1 0%` and tagged `data-pane`; later CSS and smoke target `data-pane`.

- [ ] **Step 1: Write the failing test**

```ts
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRatio } from '../src/split-container.ts';

test('horizontal applyRatio uses a flexible basis, not fixed width', () => {
  const wrapper = { style: {} } as unknown as HTMLElement;
  applyRatio(wrapper, 0.18, 'horizontal');
  assert.equal(wrapper.style.flex, '0.18 1 0%');
  assert.equal(wrapper.style.width ?? '', '');
});

test('vertical applyRatio uses a flexible basis, not fixed height', () => {
  const wrapper = { style: {} } as unknown as HTMLElement;
  applyRatio(wrapper, 0.75, 'vertical');
  assert.equal(wrapper.style.flex, '0.75 1 0%');
  assert.equal(wrapper.style.height ?? '', '');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx tsx --test tests/split-container.test.ts`
Expected: FAIL because `applyRatio()` currently sets `width`/`height`.

- [ ] **Step 3: Implement flexible sizing**

In `src/split-container.ts`:
- Change `applyRatio()` to set `wrapper.style.flex = `${ratio} 1 0%`` and clear any `width`/`height` it previously wrote.
- In `mountSplit()`, set `wrapper.dataset.pane = child.id` on every wrapper.
- Keep `mountSplitter()` and ratio persistence unchanged.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx tsx --test tests/split-container.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Do not commit**

Leave changes in the worktree. Confirm `git diff --check` is clean.

---

### Task 2: Responsive CSS, overflow protection, mobile stack

**Files:**
- Modify: `src/styles/main.css`
- Modify: `scripts/smoke.mjs`

**Interfaces:**
- Consumes: `data-pane` wrappers from Task 1.
- Produces: computed layout that smoke can assert at 1000px and 390px.

- [ ] **Step 1: Add failing smoke assertions**

After the existing 900px narrow section in `scripts/smoke.mjs`, add assertions equivalent to:

```js
check('compact desktop panes respect minimum widths',
  compact.left >= 180 && compact.right >= 220 && compact.center > 0 &&
  compact.scrollW <= compact.clientW, compact);

check('phone stacks the root split',
  phone.rootDirection === 'column' &&
  phone.paneWidths.every(w => Math.abs(w - phone.viewport) <= 1), phone);

check('phone hides root splitters', phone.rootSplittersHidden, phone);

check('phone pane bodies scroll instead of squeezing',
  phone.treeOverflowY === 'auto' && phone.streamOverflowX === 'auto' &&
  phone.messageWrap === 'anywhere', phone);

check('phone has no horizontal overflow and visible graph/terminal',
  phone.scrollW <= phone.clientW && phone.graph.w > 0 && phone.terminal.w > 0, phone);
```

Use `Emulation.setDeviceMetricsOverride` for 1000x700 and 390x844, then navigate/reload before measuring. Reuse the existing `evaluate`/`check` helpers.

- [ ] **Step 2: Run smoke to verify it fails**

Run: `npm run smoke`
Expected: FAIL on the new responsive assertions.

- [ ] **Step 3: Implement CSS**

In `src/styles/main.css`, outside the existing `@layer components`:

- Add `min-width: 0; min-height: 0; overflow: hidden` to `[data-split] > [data-pane]`.
- Add `min-width: 180px` to the first root pane and `min-width: 220px` to the third root pane.
- Add `min-height: 180px` to the first centre pane and `min-height: 140px` to the second centre pane.
- Set `#file-tree-container` and `#opencode-stream` to `min-width: 0` with `overflow-y: auto` and `overflow-x: auto`.
- Set `[data-message-text]` to `overflow-wrap: anywhere` and `white-space: pre-wrap`.
- Add `min-width: 0` to pane-header children and truncate `#opencode-model-tag`.
- In `@media (max-width: 768px)`:
  - `#workspace-container { overflow-x: hidden; overflow-y: auto; }`
  - `[data-split$="-root"] { flex-direction: column; height: auto; min-height: 100%; }`
  - Root panes become `width: 100%; flex: none !important; height: auto; max-height: none`.
  - Files and OpenCode panes get `height: 32vh`, `min-height: 180px`, `max-height: 40vh`.
  - Centre pane gets `height: 56vh`, `min-height: 320px`, `max-height: 70vh`.
  - `[data-splitter*="-root:"] { display: none !important; }`
- Keep the existing `@container` rules and centre splitter behaviour.

- [ ] **Step 4: Run smoke to verify it passes**

Run: `npm run smoke`
Expected: all checks pass, including the new 1000px and 390px checks.

- [ ] **Step 5: Do not commit**

Confirm `git diff --check` is clean.

---

### Task 3: Graph canvas ResizeObserver

**Files:**
- Modify: `src/views/graph.ts`
- Modify: `scripts/smoke.mjs`

**Interfaces:**
- Consumes: `resizeCanvas()` in `graph.ts` and `#canvas-wrapper`.
- Produces: canvas backing store that matches wrapper size after layout changes.

- [ ] **Step 1: Add failing canvas assertions**

Extend the 1000px and 1920px smoke measurements with assertions equivalent to:

```js
check('graph canvas follows pane resize',
  canvas.width === Math.floor(wrapper.clientWidth * dpr) &&
  canvas.height === Math.floor(wrapper.clientHeight * dpr),
  { canvas: [canvas.width, canvas.height], wrapper: [wrapper.clientWidth, wrapper.clientHeight], dpr });
```

- [ ] **Step 2: Run smoke to verify it fails**

Run: `npm run smoke`
Expected: FAIL after resize because the canvas was only measured on mount/mode change.

- [ ] **Step 3: Implement the observer**

In `src/views/graph.ts`:
- Add a module-level `let graphResizeObserver: ResizeObserver | null = null`.
- After the existing initial `resizeCanvas()` call, observe `#canvas-wrapper` (fallback: graph element) and call `resizeCanvas()` on each observation.
- Disconnect and null the observer in `disposeGraph()`.
- Do not add a window `resize` listener; the observer is sufficient.

- [ ] **Step 4: Run smoke to verify it passes**

Run: `npm run smoke`
Expected: all checks pass, including canvas assertions at both resized widths.

- [ ] **Step 5: Do not commit**

Confirm `git diff --check` is clean.

---

### Task 4: Full verification and deployment

**Files:**
- Modify: `02_Daily/2026-11-28.md` in the worktree (append a section)
- Deploy: worktree `dist/` to `megasrv:/var/www/spark/ui/`

- [ ] **Step 1: Run the full local gate**

Run: `npm run check`
Expected: tests, `tsc --noEmit`, build and smoke all pass.

- [ ] **Step 2: Deploy the tested bundle**

Copy the exact `dist/` from `/tmp/opencode/rls-ui-responsive-workspace` to `/var/www/spark/ui/` on `megasrv`. Do not edit nginx.

- [ ] **Step 3: Verify the deployed origin**

Run: `RLS_SMOKE_URL=https://real-life.dev/ui/ node scripts/smoke.mjs`
Expected: all checks pass at the deployed origin.

Also verify:
- `https://real-life.dev/ui/` -> 200
- its hashed JS/CSS assets -> 200
- `https://real-life.dev/gitea/` -> 200
- `https://real-life.dev/gitea/probe.git/info/refs?service=git-upload-pack` -> 403

- [ ] **Step 4: Record evidence**

Append to the worktree daily note: commands, gate results, deployed URLs, and explicit "no commit/no push" state.

- [ ] **Step 5: Final checks**

Run in the worktree: `git diff --check` and `git status --short`. Expected: clean diff check; only intended files changed.

## Self-review

- **Spec coverage:** all seven approved decisions map to Tasks 1-4.
- **Step scan:** each step has one checkable action; no "TBD" or generic validation.
- **Type consistency:** `applyRatio` signature, `data-pane`, `resizeCanvas`, and `disposeGraph` names match across tasks.
- **Review Focus:** all five likely failure modes have an owning task and assertion.
- **Proportion:** plan is decision-focused; no full program transcript.

No gaps found.
