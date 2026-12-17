# ADR 0012: Real graph relationships from the daemon

- Status: Accepted
- Date: 2026-11-24
- Implements: F03 / issue #6
- Invariants: ADR 0004 (graph is a view), ADR 0006 (provider seams), ADR 0010 (optional loopback daemon), ADR 0011 (path-keyed identity)

## Context

The canvas renders links and backlinks correctly, but the edges are synthetic: `rebuildGraphData()` invented targets from array indices. That makes the inspector and isolate mode misleading. F01 added the daemon and F02 added path identity and a live tree, so the graph can now consume real relationships parsed from the active repo while remaining fully functional offline.

## Decision

- The daemon serves `GET /api/repos/:id/graph` → `{ nodes, links }` with repo-relative path ids. It extracts `[[wikilinks]]` and relative Markdown links from Markdown, plus single- and multiline ES/TS imports, dynamic `import()`, CommonJS `require`, Go imports, Python imports and C/C++ `#include` from code. JS/TS comments are stripped before matching. Targets resolve against the indexed file set; unresolved links are dropped rather than shown as ghost nodes. Parsing is regex-based and stdlib-only (a Tree-sitter binding would require CGO and break the static daemon build), with a 300-node cap and a 1 MB per-file read limit.
- `src/data/graph-provider.ts` adds a `GraphProvider` seam with a daemon implementation and a mock implementation. Selection mirrors the other seams: the `graph` capability and non-empty base URL enable live data; failures fall back to the synthetic mock.
- The renderer keeps numeric ids. `rebuildGraphData()` maps daemon path ids to render indices, drops links whose endpoints are outside the capped node list, and preserves selection by path. Duplicate basenames remain distinct nodes.
- Filesystem changes from F02 already call `refreshActiveTree()`; that now also reloads the graph, clears focus if the focused path disappeared, refreshes the inspector from the focused path and emits `graph:refresh`. The offline synthetic graph still produces the canonical 13 nodes / 18 edges so the existing smoke assertion is unchanged.
- The gated check is reproducible from the repo: `npm run smoke:daemon` builds the static daemon, starts it with `config/daemon.smoke.json` rooted at `tests/fixtures/graph-smoke/`, runs the browser smoke and stops the daemon. The fixture has no baseline links, so the exact-edge assertion is stable.

## Consequences

- Outgoing links, backlinks and isolate mode reflect actual repository structure when the daemon is live.
- No new frontend dependency or parser runs in the browser; the office bridge remains Python-only.
- Link resolution is deliberately conservative and deterministic: leading-`/` and explicit `./`/`../` spellings win, bare extension-bearing links are treated as document-relative and try the source directory before the repo root, extension/index candidates follow for extensionless targets, and host-prefixed modules use progressively shorter path suffixes. Ambiguous suffix matches are dropped instead of choosing an arbitrary duplicate basename.
- Graph physics keeps the 300-node cap from F02; oversized repos show the first indexed files rather than stalling the canvas.
