# ADR 0011: Live repository provider and path-keyed identity

- Status: Accepted
- Date: 2026-11-24
- Implements: F02 / issue #5
- Invariants: ADR 0002 (config source of truth), ADR 0003 (framework-free frontend), ADR 0006 (provider seams), ADR 0009 (private-bind, no-auth posture), ADR 0010 (optional loopback daemon)

## Context

The file explorer renders a real drill-down tree, but its registry and trees are hardcoded in `src/data/repositories.ts`. F01 added an optional loopback daemon with a health capability list; F02 must make the left pane reflect real configured roots without breaking the offline smoke gate or the WOPI-backed `office` repository. Node identity was previously the filename label, which collides across folders and cannot be shared safely with the graph in F03.

## Decision

- Repo roots live in the daemon-side `repos` section of `config/daemon.json`; `~/home` is the default and is expanded by the daemon host. The browser never resolves or injects filesystem roots.
- The daemon serves `GET /api/repos`, `GET /api/repos/:id/tree` (including stable repo-relative `path` on every `FileNode`) and `WS /ws/files`. `fsnotify` changes are debounced per repo and broadcast as `repo:changed` / `tree:updated`. WebSocket upgrades use the same loopback-origin policy as HTTP CORS.
- `src/data/live-repos.ts` defines `RepoProvider` (`list`, `tree`, `subscribe`) with a live daemon implementation and the existing mock as fallback, mirroring `TelemetryProvider`. Selection is a capability check (`files`) plus a non-empty base URL; each operation falls back to the mock when the daemon fails.
- `office` is never served by the daemon registry; it continues to load its tree from the WOPI manifest. The registry is additive in the selector, so a live root can be selected by the selector or terminal `cd` without rewriting cwd/breadcrumb wiring.
- Focus and graph identity move from basename to repo-relative path; the basename is retained only for display. `tree:updated` joins `repo:switch` and `graph:refresh` on the existing event bus.

## Consequences

- The offline build remains fully functional and makes no network calls when the daemon is disabled or `baseUrl` is empty.
- A live tree refresh is bounded by the daemon's depth/node cap and the 800 ms client timeout; graph physics uses its own 300-node cap so large roots cannot block the browser.
- Folder expansion survives live refetches via a repo/path keyed set; graph selection survives a refresh when the same path remains in the capped node list.
- Existing mock trees stay as fallback data, but `src/` contains no daemon filesystem roots.
- F03 can build real graph edges on paths instead of labels; no further identity migration is needed.
