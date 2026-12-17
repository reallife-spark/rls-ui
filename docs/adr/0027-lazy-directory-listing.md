# 0027 — Lazy per-directory listing for the phone Files pane

Status: accepted (2026-12-07)

## Context

The mobile Cockpit Files pane needs to reach every file in a repo. It was
reading `GET /api/repos/{id}/tree`, which is deliberately bounded for the
desktop explorer: `treeDepth = 4` and `treeMaxNodes = 2000`, with dot entries
and build folders (`dist`, `vendor`, `.cache`, `.venv`, `__pycache__`, …)
dropped by `readTreeDir`.

On a real repo that bound hides the working files. For `rls-mobile` the
endpoint returned 243 nodes and **none** of the 56 files under
`src/components`, so no amount of client-side expansion could reveal
`src/components/cockpit/FilesLeaf.tsx`. Raising the bound globally is not a
fix either: fully recursive Home is roughly 109,000 nodes and would be a
multi-megabyte JSON payload per refresh.

## Decision

Add one endpoint that lists a single directory on demand:

`GET /api/repos/{id}/dir?path=<repo-relative path>`

- `path` is optional; empty means the repo root.
- The response is `{"path":..., "entries":[{"name","type","path","link"}], "truncated":bool}`
  with one level only, sorted by name, `type` `file` or `folder`.
- Symlink rows carry `link`: the target exactly as stored, so the client can
  show where a row points without a second request.
- Only the exact names `.git` and `node_modules` are skipped. Dotfiles, dot
  directories and build/vendor folders stay visible because the phone is a
  working surface, not a marketing tree.
- A symlinked directory is reported as `folder` only when it resolves inside
  the configured root; escaping or broken links degrade to a `file` row.
- A single directory is capped at 5000 entries with `truncated: true`. The
  largest current Home directory holds about 1700 entries, so the cap is a
  guard, not a normal state.
- Paths are validated (no absolute paths, backslashes, NUL, `.`/`..`/empty
  segments) and resolved with `EvalSymlinks`; a target outside the repo root
  is rejected. 400 invalid or escaping path, 404 unknown repo / missing or
  non-directory path, 500 read error.
- `GET /api/repos/{id}/tree` is unchanged. The desktop explorer and the Graph
  keep their bounded tree.

## Consequences

- The phone pays one small request per opened folder instead of one bounded
  snapshot, and can reach any depth in any repo, including Home.
- The phone shows more than the desktop explorer by design. The desktop can
  adopt `/dir` later without touching this endpoint. This supersedes the
  unmerged `feature/files-root-toggle` branch (`cb76b0d`, issue rls-ui#20): a
  client-side "All files" toggle over the bounded `/tree` cannot reach a file
  the daemon never sent, so per-directory listing replaces it rather than
  reviving it.
- The fsnotify watcher still skips dot directories and the old ignore set, so
  edits inside `.opencode` or `dist` do not push a live refresh; the manual
  refresh and pull-to-refresh cover them. Widening the watcher would risk
  inotify limits on Home's worktree copies and is deliberately out of scope.
- Listing is read-only and loopback-origin CORS like the rest of the daemon.

## Verification

`server/repos_test.go` covers dot-entry visibility, exact `.git`/`node_modules`
exclusion, nested paths, the entry cap, unsafe paths and symlink containment
and classification, including the reported `link` target. `server/api_test.go`
covers the handler shape, the link field and the 400/404 paths. `go test ./...`,
`go vet ./...` and `go build ./...` pass, and the live daemon answers
`/api/repos/rls-mobile/dir?path=06_Projects/opencode-mobile/src/components/cockpit`
with 21 entries including `FilesLeaf.tsx`.
