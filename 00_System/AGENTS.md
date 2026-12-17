# AGENTS.md — Real-Life Spark UI (`rls-ui`)

## Up

Cross-repo Home for the whole `/mnt/knowledge` set:

- Charter: `/mnt/knowledge/home/00_System/AGENTS.md`
- Registry row: `/mnt/knowledge/home/00_System/gitea-index.md` — `reallife-spark` → `rls-ui`
- Pointer doc: `/mnt/knowledge/home/05_Knowledge/docs/rls-ui.md`
- Vault routing: `/mnt/knowledge/home/00_System/vault-map.md`

## Architecture & layout invariants

- The shell is a three-column workspace: `18%` File Explorer | `50%` Center | `32%` OpenCode. Defaults live in `config/workspaces.json`, are restored by **Reset Split** and by double-clicking any splitter.
- There is **one** generic, config-driven `SplitContainer` (`src/split-container.ts`). Do not reintroduce four bespoke splitters. Ratios and limits come from `config/workspaces.json`; handles are absolutely positioned on boundaries so they do not skew the configured percentages. Keep the drag shield and live percentage HUD.
- Keep the 38 px top telemetry strip with four nodes: `raxxar`, `agx32`, `agx64`, `vmfarm`, with expandable per-node detail. The strip's `+` adds SSH monitor targets from `config/monitor.json`; the monitor allowlist is `htop`, `jtop`, `top` and the shell runs as `pty.user` (never root).
- Keep the named workspaces in `config/workspaces.json`: `cockpit` (graph 75% / terminal 25%), `studio` (context / editor), `vm` (the daemon noVNC sandbox, labelled **VM**), `desktop` (the Collabora editor, labelled **Desktop**), `gitea` (labelled **Gitea**, same-origin forge frame) and `local-ai`. The `file-explorer` and `opencode` leaves are shared across workspaces; switching mode swaps only the center. The surface ids match rls-mobile: `vm` is noVNC and `collabora` is the editor (ADR 0029).
- Hosted multi-user mode is `auth.mode=local` on the deployed daemon: public app login at `https://real-life.dev/ui/`, SQLite accounts/sessions, vmfarm Unix accounts and Homs, `sbx` Docker Sandboxes, per-user full VMs, scoped Office tokens and per-user OpenCode Chat. `auth.mode=none` stays the loopback default. See ADR 0021; the gated browser check is `npm run smoke:auth`.
- The OpenCode pane's default tab is the server's own Desktop UI, framed from the daemon's loopback UI proxy (`opencode.uiProxyAddr`; `opencode.uiUrl` advertises a public origin). The bespoke chat stays as the offline fallback and keeps voice, office and context sync.
- The graph collapses link communities above `MAX_3D_NODES` (200) for 3D and refuses 2D physics above `MAX_PHYSICS_NODES` (160), reporting both in the HUD. Animation respects `prefers-reduced-motion` and the frame-budget fallback.
- Every view implements the `ViewDefinition` contract (`id`, `mount(container, ctx)`, `update?`, `unmount?`) in `src/views/registry.ts`. Add a view by registering it there — do not hard-code a new switch in `shell.ts`.
- `config/*.json` is the runtime source of truth. `localStorage` key `rls-ui:config` holds user overrides only; **Reset to repo default** clears them. Never persist view source in the browser.
- Keep the dark GitHub-like palette (`gh-*` Tailwind tokens) and Inter/JetBrains Mono typography. Tailwind is compiled at build time; do not reintroduce the CDN script.
- Graph presentation is `config/graph.json`: the classic token style in `defaults`/`repos` and the star-map block in `starmap.defaults`/`starmap.repos`. Browser overrides live in `rls-ui:config`; keep the starmap styler and the classic 2D fallback on that seam.
- The UI stays framework-free and renders locally. The loopback-only Go daemon (`server/`) provides the live files, graph, PTY, OpenCode, office and telemetry seams; with it stopped or disabled, every view falls back to mock. The checked-in `config/daemon.json` points at `127.0.0.1:8787` and `activeRepo: "rls-ui"`; the office bridge remains a separate external WOPI/Collabora service.
- `dist/` is committed; Vite uses `base: './'` so the build works from any static path.

## App help

For how-to or usage questions about RLS UI, load the `rls-ui-help` skill and answer from `docs/help/user/`. Default to RLS UI; answer from the generated `docs/help/rls-mobile/` snapshot only when the user explicitly asks about the RLS Mobile app. Refresh the snapshot with `npm run sync:help`; `npm run check:help` detects drift.

## Checks

Run `npm run check` before reporting done. It runs unit tests, `tsc --noEmit`, the Vite
build and the headless-Chromium smoke. The canonical full check is `bin/home verify rls-ui`
from `/mnt/knowledge/home`; the pre-push hook runs the fast check.

## Change / redeploy loop

`npm run dev` → `npm run check` → `npm run build` → commit source and `dist/` → static serve. `npm run check` runs unit tests, `tsc --noEmit`, the Vite build and a headless-Chromium smoke test. Add a smoke assertion whenever layout or a view lifecycle changes.

**Save to repo** works only under `npm run dev` (Vite middleware at `/__rls/config`, allow-listed to `config/*.json`). Static builds offer clipboard/download export instead.

## Engineering boundary

When wiring real backends, use a lightweight Go daemon or Tauri v2 for filesystem indexing, PTY spawning, telemetry ingestion and OpenCode API proxying. Keep frontend rendering fast and local. Code, history and remotes live in this repo; major cross-repo knowledge stays in the Home vault and is pointed at, not copied.

The cross-repo Voice Contract and Display Target contract live in Home at
`/mnt/knowledge/home/05_Knowledge/docs/adr/0007-unified-voice-display-contract.md`; this repo
owns the cockpit and display surface, not the contract text.

## Wiring roadmap (replace mock data with live backends)

1. **OpenCode pane (right 24%)** — connect to the local OpenCode server (`opencode serve --port 4096`) through its REST API (`POST /session/:id/message`) and SSE stream (`GET /event`), or embed a real PTY with `xterm.js`. On file-edit events, hot-reload the affected file in Studio.
2. **Bottom terminal (cockpit 25%)** — replace the simulated command parser with `xterm.js` attached to a backend PTY (`portable-pty` in Tauri or Go `creack/pty` over WebSocket).
3. **File explorer, starmap and 3D graph** — index the active repository with backend filesystem watchers (`fsnotify`) and parse Markdown `[[wikilinks]]` plus Tree-sitter code imports into `{ nodes, links }`. Feed these into the canvas renderer; the 2D path is the star-map and the 3D orbit stays separate.
4. **Telemetry strip** — implement a `WebSocketTelemetryProvider` that streams CPU, RAM, GPU/NPU and thermal metrics from node agents (`tegrastats`, DCGM/NVML, `/proc/stat`). Preserve the pill + popover interaction.
5. **Studio & Desktop** — bind Studio panes to `fsnotify` hot-reload events, keep the Studio Context tab on the selected OpenCode session, and keep the `desktop` workspace embedding Collabora CODE through the WOPI host while `vm` hosts the noVNC sandbox. Agent edits go through `rls-doc` at file level and must respect the WOPI lock; human live sync is checked manually in two browsers before release.

## Source

Derived from the Gemini conversation at <https://share.gemini.google/teMP6URAzUHt>. `docs/prototype/index.html` is the frozen original; `docs/conversation.md` is the raw source and `docs/spec.md` the distilled specification. Architecture decisions are in `docs/adr/`.

## Registry and spine

This repo is a registered `repo` in Home's `/mnt/knowledge/home/00_System/gitea-index.md`. The numbered spine `00_`–`07_` is canonical; root identity names are relative symlinks into it. `PLAN.md` and `hot.md` in `02_Daily/` contain only this repo's content. Projects live under `06_Projects/` and are not registered units. Implementation plans live in `docs/superpowers/plans/`; architecture decisions live in `docs/adr/`.

## Agent skills

### Issue tracker

Gitea Issues in `reallife-spark/rls-ui` (daily forge). GitHub is the archive/upstream mirror only. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
