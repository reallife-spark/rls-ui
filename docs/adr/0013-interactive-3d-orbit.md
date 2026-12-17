# ADR 0013: Interactive 3D orbit on the plain canvas

- Status: Accepted
- Date: 2026-11-24
- Implements: F04 / issue #7
- Invariants: ADR 0003 (framework-free canvas), ADR 0004 (graph is a view), ADR 0011 (path-keyed identity)

## Context

The cockpit already renders a manual perspective projection with `rotX`/`rotY`, but 3D is effectively a fixed camera: pointer events only drag nodes in the screen plane and never change rotation. The feature brief promises an interactive 3D orbit, while ADR 0003 rules out a 3D framework.

## Decision

- `src/state.ts` adds a transient `dragOrbit` record alongside `dragNode`. It is never persisted or written to config.
- `src/data/graph-data.ts` exposes pure helpers: `orbitFromDelta()` maps screen deltas to `rotY` (wrapped) and `rotX` (clamped to ±1.4 rad), and `cameraPlaneDelta()` is the inverse of the linearized projection, returning a world-space delta with `x`, `y` and `z` components.
- In 3D mode, `pointerdown` on empty canvas starts an orbit; `pointermove` updates `rotX`/`rotY` live and `pointerup`/`pointercancel` ends it. Dragging a node still selects and moves the node: in 3D the delta is mapped back through `cameraPlaneDelta()` so it follows the pointer at any orbit angle, in 2D the existing screen-plane assignment is unchanged.
- Recenter restores the default camera including orbit. Wheel zoom keeps the existing 0.3–3 clamp. Mode toggle, isolate, hover, focus, stats and `project()` keep their existing contracts.
- A small read-only `__RLS__.camera()` / `__RLS__.graph()` seam lets the headless smoke assert that an empty-canvas drag changes rotation while a node drag does not.

## Consequences

- Orbiting requires no new dependency and stays within the plain-canvas renderer.
- Node dragging in 3D may adjust `z` as well as `x`/`y`; that is the camera-plane motion the projection implies and removes the old angle-dependent drift.
- Camera orbit is deliberately transient: reloading or switching workspaces does not restore it, and config remains the source of truth for durable settings.
- Drag ownership is tracked by pointer id: only a primary-button press can start or move a drag, a second pointer cannot take it over, and pointer moves without the primary button end it. `disposeGraph()` and `rebuildGraphData()` clear both transients so a stale orbit cannot fire on hover after a workspace switch or live refresh.
- The new smoke checks raise the offline gate from 41 to 48 checks and keep all existing geometry assertions intact.
