# Spec — Real-Life Spark UI

## Purpose

A local developer cockpit that keeps repo structure, a knowledge graph, a collaborative document/UI canvas, a live office editor, a terminal and an OpenCode agent visible in one window. Most backends are still mocked so layout and interaction can be reviewed before integration; the office bridge and its manifest are live. The frontend is modular and config-driven so changes redeploy quickly.

## Source

- Ideas: Gemini share `https://share.gemini.google/teMP6URAzUHt` (2026-11-22). Verbatim transcript: `conversation.md`.
- Implementation base: `/home/raxxar/Downloads/opencode_graph_ide_prototype.html`. Its markup and resizer visuals are frozen in `docs/prototype/index.html`; the live app is built from `src/`.
- Architecture decisions: `docs/adr/`. Domain terms: `GLOSSARY.md`.

## Layout contract

```
+-----------------------------------------------------------------------------------+
| TELEMETRY: [raxxar CPU/GPU] [agx32 CPU/GPU] [agx64 CPU/GPU] [vmfarm CPU/GPU]        | 38px
+----------------+-------------------------------------------------+----------------+
| FILES 18%      | CENTER 50%                                      | OPENCODE 32%   |
| rls-ui default | cockpit: Graph 75% / Terminal 25%              | OpenCode       |
| repo selector  | studio:  Context / Editor                      | Desktop UI     |
| drill-down     | VM:      noVNC sandbox                         | (chat is the  |
| inspector      | Desktop: Collabora · Gitea: forge frame         | fallback tab)  |
+----------------+-------------------------------------------------+----------------+
```

Proportions are defaults, not fixed. A single config-driven `SplitContainer` renders every split; handles are absolute overlays, draggable with pointer capture, with a drag shield, floating percentage HUD, double-click per-split reset and a global **Reset Split** button.

## Configuration model

`config/workspaces.json` is the source of truth. It mirrors Obsidian's serialized workspace tree:

```json
{
  "active": "cockpit",
  "workspaces": {
    "cockpit": {
      "main": {
        "type": "split", "direction": "horizontal",
        "ratio": [0.18, 0.5, 0.32],
        "limits": [[0.16, 0.34], [0.32, 0.68], [0.16, 0.34]],
        "children": [
          { "type": "tabs", "children": [{ "type": "leaf", "view": "file-explorer", "shared": true }] },
          { "type": "split", "direction": "vertical", "ratio": [0.75, 0.25],
            "children": [{ "type": "leaf", "view": "graph" }, { "type": "leaf", "view": "terminal" }] },
          { "type": "tabs", "children": [{ "type": "leaf", "view": "opencode", "shared": true }] }
        ]
      }
    }
  }
}
```

`config/theme.json` holds the `gh-*` colour tokens; `config/snippets/` holds optional CSS. `src/persistence.ts` deep-merges these with the `rls-ui:config` localStorage override. `setSplitRatio` rebalances siblings within `limits` when a boundary is dragged. **Reset to repo default** drops all overrides.

## View contract

`src/views/registry.ts` registers the view types:

| View | Role |
|---|---|
| `file-explorer` | repo tree, selector and node inspector |
| `graph` | 2D force layout / 3D projected orbit canvas |
| `terminal` | command line that drives mode and repo changes |
| `opencode` | agent conversation, focus file, quick prompts |
| `studio` | session Context ledger, Markdown source/preview, diff banner, live UI sandbox |
| `vm` | daemon noVNC sandbox with saved docker/vm/vnc connections |
| `collabora` | Collabora landing (templates + manifest documents) and editor |

Each implements `id`, `mount(container, ctx)`, `update?(state?)` and `unmount?()`. `ViewContext` exposes `workspace`, `config`, `setWorkspace`, `setThemeOverride`, `resetOverrides` and an event bus. Telemetry is shell chrome, not a view; the inspector is a sub-component of the explorer/graph.

## Interaction model

- **File explorer** — one folder per expansion from the daemon's `/dir` endpoint, live-refreshed on fsnotify; select a file to set the OpenCode focus and inspector. Repo selector switches the tree and graph.
- **Graph** — 2D force layout and 3D projected orbit, node drag, wheel zoom, hover info, click to focus, isolate-selected neighborhood mode, outgoing-link and backlink arrows, live node/edge count.
- **Terminal** — `help`, `ls`, `cd <repo>`, `clear`, `studio`, `vm`, `graph 2d|3d`, `focus <name>`. Commands drive real workspace/repo changes.
- **Studio** — Context is the default tab and lists the selected session's prompt attachments, tool-touched files and workspace spine, with exact token counts when the daemon offers `/api/tokenize`; Editor keeps the Markdown source/preview split, the AI diff banner and the live UI sandbox.
- **VM workspace** — saved Docker/VM/VNC connections with purpose and working directory, connected through the daemon's desktop API and rendered as a real noVNC canvas. Take control / Let AI drive set the driver (human priority wins); snapshot, restore and detach remain.
- **Desktop workspace** — the mobile Collabora surface: a landing with templates and manifest documents (draft badges included) that opens the same-window editor. A selector switches documents and "Open in tab" opens the same editor in a new tab. A human editing in the browser holds the WOPI lock; `rls-doc` refuses to overwrite a locked file.
- **Telemetry** — four compact pills with CPU/GPU percentages and sparklines, refreshed every 1.5 s; click for a detail popover with memory, temperature and VRAM. `TelemetryProvider` is the seam for a real WebSocket feed.
- **Voice** — the OpenCode pane has Mic and Mute controls. Mic starts the Web Speech lifecycle on demand, shows the interim transcript read-only in the prompt and delivers the trimmed final transcript once on end; the prompt is still sent explicitly. Spoken replies are sanitized, prefer Piper through the gated daemon proxy and fall back to browser synthesis. A glasses profile enlarges type and hit targets without hiding any menu. ADR 0020 records the contract.

## Data model (prototype)

`src/state.ts` holds repo, cwd, focus file, selected node, isolate flag, graph mode, camera, nodes, links, pending doc diff and UI theme. `src/data/repositories.ts` maps `home`, `sparknet`, `obsidian-vault` and `opencode-core` to file trees, plus an `office` repository whose tree comes from the WOPI host's `/manifest.json` at the URL in `office.manifestUrl`. Graph nodes carry an id, label, extension group, colour and position; links are source/target id pairs. Mock trees remain in place; the office repository is the first live data source. Endpoints come from `config/office.json` plus the `rls-ui:config` override — never from a hardcoded address in `src/`.

## Build & verification

`npm run check` runs the TypeScript unit tests, `tsc --noEmit`, `vite build` and `scripts/smoke.mjs`. The smoke test serves `dist/`, drives it through headless Chromium, asserts layout/branding/view mounting/theme overrides and voice control/capability state, and captures `/tmp/opencode/rls-ui-preview.png`. `npm run smoke:voice` is a gated loopback smoke with a stub Piper server and a real daemon: capability negotiation, raw PCM proxying and the cross-repo sanitizer fixture. It accepts `--url` or `RLS_SMOKE_URL` to verify an already-served build; local and deployed runs share 38 checks, with geometry checks at 1600x900 and a narrow-container pass at 900x600, plus static-host checks for target origin, same-origin assets, no external scripts/stylesheets and graceful save-back failure. Pane widths are relative to the configured split and container queries adapt headers in small embedded windows; the mode switcher is a keyboard-navigable tablist and Settings is a labelled dialog with Escape and click-outside close. With `--collab`, `RLS_OFFICE_BASE_URL` and `RLS_WOPI_BASE_URL` (see README), the harness adds 16 checks for endpoint health, direct WOPI PutFile/GetFile, runtime config, the editor iframe and `WOPISrc`, the office repo/graph and the Settings inputs (54 total). Python suites run separately: `python3 -m unittest discover -s deploy/office` and `python3 -m unittest discover -s tools/rls-doc`. Live human sync across two browsers is a manual release gate, not a headless assertion. `dist/` is committed with `base: './'` and served by `npm run serve` at <http://127.0.0.1:4173/>; there is no CI workflow yet. GitHub Pages is unavailable to this private repo on a free personal account, and changing visibility is out of scope.

## Backend wiring roadmap

1. OpenCode REST + SSE (`opencode serve --port 4096`) or an embedded PTY for the right pane; hot-reload Studio on file-edit events.
2. `xterm.js` over a WebSocket PTY (`portable-pty` / `creack/pty`) for the bottom terminal.
3. `fsnotify` directory watches plus `[[wikilink]]` and Tree-sitter import parsing to produce `{ nodes, links }`.
4. Implement `WebSocketTelemetryProvider` for `tegrastats`, DCGM/NVML and `/proc/stat` on the four nodes.
5. Collabora CODE on `agx64` plus the `rls-doc` CLI for file-level agent edits, with WOPI locks protecting documents a human has open. ADR 0009 delivers this seam natively on ARM; the OpenCode pane itself is still simulated. A manual two-browser sync check remains the release gate.
