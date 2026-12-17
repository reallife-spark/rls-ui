# F02 — File explorer: live filesystem index + repo registry

- Date: 2026-11-23
- Status: proposed
- Source: Gemini conversation turn 1 (drill-down file tree, `~/home` default, repo scoping) and
  wiring roadmap item 3 (`fsnotify` indexing).
- Depends on: F01 (daemon seam).
- Ticket: "F02: live file explorer" — see ticket backlog.
- Invariants: ADR 0002 (config truth), ADR 0004 (explorer is a shared view), ADR 0005 (shared
  leaves stay mounted).

## Intent / why

The left pane should show the **real** active repository, not a hardcoded mock, defaulting to
`~/home`, and re-index when the user `cd`s or picks a repo. This is the substrate the graph
(F03) and Studio (F08) build on.

## Current state

- `src/views/file-explorer.ts` renders a drill-down tree with expand/collapse, collapse-all,
  home-root, a repo selector, and click-to-focus (sets OpenCode focus + inspector). All of that
  interaction is built and works.
- `src/data/repositories.ts` holds **hardcoded** trees for `home`, `sparknet`, `obsidian-vault`,
  `opencode-core`, plus `office` (empty, filled at runtime). Only `office` is live: its tree comes
  from the WOPI `/manifest.json` via `loadOfficeManifest()` (`file-explorer.ts:102`).
- `switchRepository()` (`file-explorer.ts:79`) rewires cwd/breadcrumb/terminal prompt/OpenCode cwd,
  rebuilds the graph and re-renders. `getNodeByPath()` walks the mock tree by index path.
- The conversation's prototype repo set included `neural-graph-api`; the current set differs.
  The live registry should be driven by config, not a fixed literal list.

## Target behavior

1. The daemon (F01) indexes a configured set of repo roots and serves:
   - `GET /api/repos` → `[{ id, label, cwd, root }]`.
   - `GET /api/repos/:id/tree` → the `FileNode[]` shape already used by the frontend
     (`{ name, type: 'file'|'folder', children? }`), with a stable `path` per node.
   - `WS /ws/files` emits `repo:changed` / `tree:updated` events on `fsnotify` changes.
2. Repo roots come from config (`config/daemon.json` or a `repos` section), defaulting to the
   real `~/home`. The registry is data, not a hardcoded literal. `office` remains a special
   repository backed by the WOPI manifest (unchanged).
3. When the daemon is available and the repo is a live root, the explorer renders the real tree;
   expand/collapse lazily fetches children if the tree is deep. When unavailable, it falls back to
   the existing mock `REPOSITORIES` so the offline gate stays green.
4. `switchRepository()` and terminal `cd` continue to work; a live `cd <repo>` triggers a re-index
   and `graph:refresh`. Filesystem change events re-render the tree and emit `graph:refresh`.
5. Node identity moves from filename-label to **repo-relative path** (shared with F03). The
   inspector and focus continue to display the basename but key on path.

## Contract / interface

- Reuse the existing `FileNode`/`Repository` types (`src/data/repositories.ts`); add `path`.
- New `src/data/live-repos.ts` (or extend `repositories.ts`) implementing a `RepoProvider` seam:
  `list()`, `tree(id)`, `subscribe(handler)`; `LiveRepoProvider` (daemon) and the existing mock as
  fallback, mirroring `TelemetryProvider` (ADR 0006).
- Events: reuse `repo:switch`, `graph:refresh`; add `tree:updated`.

## Acceptance criteria

1. With the daemon up and `~/home` configured, the explorer shows the real `~/home` tree; expanding
   a folder shows real children; selecting a file sets OpenCode focus + inspector.
2. `cd sparknet` (terminal) or the repo selector scopes to the real repo and rebuilds the graph.
3. Creating/deleting a file on disk updates the tree within ~1 s without a reload (fsnotify).
4. With the daemon stopped, the explorer is identical to today (mock), all 38 smoke checks pass.
5. `office` repository still loads from the WOPI manifest unchanged.
6. No hardcoded repo roots in `src/`; roots come from config.

## Verification

- Unit tests for the `RepoProvider` fallback and path-keyed focus.
- Smoke: daemon-absent mock tree unchanged; gated `--daemon` check that a live root renders and a
  file-change event re-renders.
- `npm run check`, `git diff --check`.

## Out of scope / non-goals

- No graph edge extraction here (F03). No file content editing here (F08).
- Do not remove the mock registry; it is the offline fallback.
- Do not change the shared-leaf mounting behaviour.

## Left to the builder

Choose lazy-load depth vs full-tree fetch, debounce for fsnotify bursts, and how `~/home` resolves
on the daemon host. Keep the office repo path intact. Do not commit unless requested.