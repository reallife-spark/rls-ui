# ADR 0029 — Mobile surface parity: VM, Desktop, Studio context, live files, 3D volume

- Status: Accepted
- Date: 2026-12-09
- Supersedes: ADR 0025's "Desktop = noVNC / Office = Collabora" naming where it conflicts;
  ADR 0028 decision 2 (surface labels)
- Related: ADR 0004 (OpenCode is a shared view), ADR 0027 (lazy directory listing),
  ADR 0022 (starmap graph mode), rls-mobile ADR 0008 (local AI workplace context)

## Context

`rls-ui` and `rls-mobile` still described the same two surfaces with opposite names:
`rls-ui` hosted Collabora in the workspace labelled **Office** and the noVNC sandbox in
**Desktop**, while the phone uses **VM** for the daemon noVNC sandbox and **Desktop** for
the Collabora landing/editor. The desktop Studio had no session context surface, the Files
pane still rendered one bounded `/tree` snapshot, and 3D nodes were seeded on a flat ring
with `z = ±55`, so 3D read as a tilted disc. The starmap also painted a decorative
starfield, nebula and shooting star behind the graph.

The owner asked for: live and accurate files; fewer graph decorations with 3D filling the
volume on switch; Studio matching the mobile app including the selected session's context;
Office removed in favour of a mobile-style VM; and Desktop represented as on the phone.

## Decision

1. **Surface ids match behaviour.** View `vm` is the daemon noVNC sandbox; view
   `collabora` is the Collabora editor. Workspace `vm` hosts `vm` (labelled **VM**),
   workspace `desktop` hosts `collabora` (labelled **Desktop**). The Office label is gone.
   Stored `rls-ui:config` overrides carry `uiSchema: 2`; pre-v2 view ids are remapped once
   (`vm` → `collabora`, `vm-display` → `vm`).
2. **Files load one directory level per expansion** from `GET /api/repos/:id/dir`, with
   `ws/files` refreshes of the root and every loaded level. The bounded `/tree` remains
   the graph's input. Symlink targets, truncated listings and load failures are visible;
   a failed live read is an error with retry, never a silently empty directory.
3. **Studio has two top tabs, Context and Editor.** Context ports the mobile ledger
   (`context-ledger`, `context-source`, `context-tokenize`) onto `OpenCodeMessage` and
   shows the selected session's prompt attachments, tool-touched files and the workspace
   spine, with exact `/api/tokenize` counts when the capability is present. Editor keeps
   the existing source/preview split and the Live UI sandbox.
4. **VM keeps saved connections** (docker/vm/vnc, purpose, workdir) and connects through
   the daemon. The daemon gains `POST /api/desktop/connect`, `GET
   /api/desktop/sandboxes?connection=`, and `POST /api/desktop/{id}/driver` (with an
   `/input-mode` alias); human priority still wins in the driver handler.
5. **Desktop is the mobile Collabora surface**: a landing with templates and manifest
   documents, draft badges, then the same-window editor. The configured document still
   opens on mount so the existing office smoke path stays valid; the Library button
   returns to the landing.
6. **The starmap has no decorative background.** The parallax star layers, nebula and
   shooting star are removed; `starsDrawn` stays in the stats seam and reports `0`.
   `starmap.density` now scales node glow instead of star count.
7. **3D fills the volume.** Entering 3D reseeds nodes on a deterministic rank-sized
   Fibonacci shell, eases from the 2D positions over 520 ms (reduced motion snaps),
   runs 3D physics with a soft containment wall, and fits the camera to the projected
   volume. Recenter uses the same fit. The 200-node cluster cap is unchanged.

## Consequences

- Existing saved workspaces migrate once; a downgrade would mis-map the ids.
- The Files pane now issues one request per expanded level instead of one bounded tree.
- The mobile Studio ledger and the desktop one are separate ports; the mobile copy keeps
  owning the phone UI, and both are pure TS so they can converge later.
- The known WOPI `CheckFileInfo` blank-iframe issue is unchanged; Desktop surfaces it in
  the status line instead of failing silently.
- Gates: unit tests, `tsc`, Vite build, offline smoke, daemon/Go tests; gated desktop,
  office and OpenCode smokes remain operator checks.
