# F04 — Graph: interactive 3D orbit + rendering hardening

- Date: 2026-11-23
- Status: proposed
- Source: Gemini conversation turn 1 & prototype summary ("3D perspective orbit mode", "drag nodes,
  zoom, isolate").
- Depends on: none (frontend only). Pairs with F03 but does not require it.
- Ticket: "F04: interactive 3D orbit" — see ticket backlog.
- Invariants: ADR 0003 (framework-free canvas), ADR 0004 (graph view), one SplitContainer.

## Intent / why

The conversation promised a "3D perspective orbit mode." Today the 3D mode is a **fixed-angle
projection**: the camera has `rotX`/`rotY` but nothing rotates them interactively. This track makes
3D a true orbit you can drag, and hardens a few rendering gaps — without introducing a 3D framework
(ADR 0003 keeps the plain-canvas approach).

## Current state

- `src/data/graph-data.ts:project()` does a manual rotate-X/rotate-Y + perspective projection using
  `state.cam.rotX/rotY/zoom/x/y`. Default `rotX=0.35, rotY=0.45` (`state.ts:36`).
- `src/views/graph.ts` pointer handlers: `pointerdown` picks/dragges a **node**; `pointermove` drags
  the node's `x/y` only; `wheel` zooms. **There is no drag-to-orbit** — `rotX/rotY` never change
  except via `btn-recenter` reset. Node drag in 3D ignores `z`.
- `btn-mode-2d` / `btn-mode-3d`, `btn-toggle-orphans` (isolate), `btn-recenter`, hover HUD, stats are
  built. `disposeGraph()` unsubscribes stats on unmount.

## Target behavior

1. **Orbit:** in 3D mode, dragging on empty canvas (not on a node) rotates the camera: horizontal
   drag → `rotY`, vertical drag → `rotX` (clamped to avoid gimbal flip). Dragging a node still moves
   the node. Use pointer capture consistent with the existing handlers.
2. **Node drag in 3D:** move the node in the camera plane (map screen delta back through the inverse
   projection) so dragging feels correct at any orbit angle; optionally allow `z` via a modifier.
3. **Zoom** stays wheel-based; keep the existing `0.3–3` clamp. Add a recenter that also resets orbit.
4. Keep 2D behaviour unchanged. Mode toggle, isolate, hover, focus, stats unchanged.
5. Optional hardening: depth-sort already exists; ensure labels/arrows remain legible while orbiting;
   keep the canvas DPR resize correct on splitter drag (already handled by `resizeCanvas`).

## Contract / interface

- Extend `state.cam` usage only; no new view or config required. Keep `project()` signature.
- Add a `dragOrbit` transient (not persisted) alongside `dragNode` in `state.ts`.
- Reuse `graph:mode`, `graph:refresh`, `graph:select` events.

## Acceptance criteria

1. In 3D, dragging empty canvas orbits the scene (rotX/rotY change); the projection updates live.
2. Dragging a node still moves that node, not the camera, at any orbit angle.
3. Wheel zoom and recenter work; recenter restores the default orbit.
4. 2D mode is byte-for-byte unchanged; isolate/hover/focus/stats unchanged.
5. All 38 smoke checks pass; add a smoke/unit assertion that an orbit drag changes `cam.rotY` and a
   node drag does not.
6. No new dependency; still plain canvas (no Three.js/react-force-graph).

## Verification

- Unit test the orbit math (screen-delta → rotX/rotY) and inverse-projection node drag.
- Smoke: mode toggle + a scripted orbit drag changes projection; geometry checks still green.
- `npm run check`, `git diff --check`.

## Out of scope / non-goals

- No real edge data (F03). No 3D library/framework. No change to 2D physics.
- Do not persist camera orbit to config (it is transient view state).

## Left to the builder

Choose orbit sensitivity, rotX clamp range, and whether to add modifier-key `z` drag. Keep the
pointer-capture pattern consistent with `split-container.ts`. Do not commit unless requested.