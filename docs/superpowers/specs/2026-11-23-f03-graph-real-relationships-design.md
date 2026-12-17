# F03 — Graph: real relationships (wikilinks + Tree-sitter imports), path ids

- Date: 2026-11-23
- Status: proposed
- Source: Gemini conversation turn 1 ("2D/3D Obsidian-like representation of the links and
  backlinks and relationships between the files") and wiring roadmap item 3 (parse Markdown
  `[[wikilinks]]` + Tree-sitter code imports into `{ nodes, links }`).
- Depends on: F01 (daemon seam), F02 (live index / path identity).
- Ticket: "F03: real graph relationships" — see ticket backlog.
- Invariants: ADR 0004 (graph is a view), ADR 0006 (provider seam), config truth.

## Intent / why

The graph is the product's centerpiece, but its edges are currently **fake**. This track replaces
synthetic edges with real relationships parsed from the active repo, so outgoing links and
backlinks mean what the conversation promised.

## Current state

- `src/data/graph-data.ts:rebuildGraphData()` builds one node per file, then invents edges:
  `target = (i * 7 + 3) % nodes.length`, plus a second edge every third node
  (`graph-data.ts:26-35`). **No relationship is read from any file.**
- Node id is the array index; identity is the filename **label** (`state.nodes.find(n => n.label === …)`
  in `file-explorer.ts` and `graph.ts`). Duplicate basenames in different folders would collide.
- The inspector (`file-explorer.ts:updateInspector`) and graph arrows already render outgoing /
  backlinks correctly **from whatever edges exist** — so once edges are real, the UI is real.
- Rendering/interaction (2D force, 3D projection, drag, zoom, isolate, arrows, counts) is built;
  this track does not change it except to consume real data and path ids.

## Target behavior

1. The daemon parses the active repo and serves `GET /api/repos/:id/graph` → `{ nodes, links }`:
   - **Markdown:** extract `[[wikilinks]]` and relative Markdown links; resolve to repo-relative
     paths; an edge `source → target` means "source links to target."
   - **Code:** parse imports with Tree-sitter (`import … from`, `require`, `#include`, Go/Python
     imports) for the languages present; resolve to repo-relative paths where possible.
   - Unresolved targets become optional "external" nodes or are dropped (builder's choice, documented).
2. Nodes carry a stable **path id** (`id` = repo-relative path string or a hash), `label` = basename,
   `group` = extension, `color` from the existing `NODE_COLORS`. Links are `{ source, target }` path
   pairs. The frontend maps path ids to the numeric indices the canvas renderer uses.
3. `rebuildGraphData()` consumes the live `{ nodes, links }` when the daemon graph capability is
   present; otherwise it keeps the current synthetic mock so the offline gate stays green.
4. Selecting a node / focusing a file shows **real** outgoing links and backlinks in the inspector;
   the isolate-neighborhood mode isolates the real neighborhood.
5. Filesystem changes (F02 `tree:updated`) trigger a graph re-parse/refresh.

## Contract / interface

- Extend `GraphNode`/`GraphLink` (`src/state.ts`) with a path identity; keep the numeric render index
  internal to the canvas. Provide a `path ↔ index` map.
- New `GraphProvider` seam (mock vs daemon), mirroring `TelemetryProvider`.
- Reuse `graph:refresh`, `graph:select`, `file:focus` events. Inspector keys on path, displays basename.

## Acceptance criteria

1. For a repo with known `[[wikilinks]]`, the graph shows exactly those edges (no synthetic edges);
   the inspector's outgoing/backlink lists match the file's actual links.
2. For a code repo, import edges appear (e.g. `src/index.ts → src/utils.ts`).
3. Two files with the same basename in different folders are distinct nodes (path ids).
4. Isolate mode shows only the selected node's real neighborhood.
5. With the daemon stopped, the graph is identical to today (synthetic mock), 38 smoke checks pass.
6. The smoke's current `13 nodes · 18 edges` mock assertion still holds in mock mode; a gated
   `--daemon` assertion checks a real fixture repo's exact edge set.

## Verification

- Unit tests: wikilink extraction, import resolution, path-id uniqueness, mock fallback.
- A small fixture repo with known links for the gated smoke check.
- `npm run check`, `git diff --check`.

## Out of scope / non-goals

- No change to graph rendering/physics or 3D orbit (F04 owns orbit).
- No cross-repo graph; scope is the active repo (matches conversation).
- Do not delete the synthetic mock; it is the offline fallback.

## Left to the builder

Choose Tree-sitter binding strategy in Go (e.g. `smacker/go-tree-sitter`), link-resolution rules for
ambiguous wikilinks, and whether unresolved targets render as ghost nodes. Keep the renderer contract
stable. Do not commit unless requested.