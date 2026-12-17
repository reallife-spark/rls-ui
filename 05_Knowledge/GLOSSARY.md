# Glossary — Real-Life Spark UI

Terms used in this repo's code, config and docs. See [`docs/spec.md`](../docs/spec.md) for the layout contract and [`docs/adr/`](../docs/adr/) for the decisions behind them.

**Active workspace** — The workspace named by `active` in `config/workspaces.json`; overridable per browser via `rls-ui:config`. Default: `cockpit`.

**Cockpit** — The default workspace: file explorer, graph over terminal, OpenCode. Named after the product, not a view type.

**Config override** — A partial config stored in `localStorage` under `rls-ui:config`. Deep-merged over the checked-in JSON at startup; cleared by **Reset to repo default**.

**API mode** — The default way humans and AIs do work: deterministic daemon, file and WOPI seams. Contrast with **Visual mode**.

**Attribution ledger** — A daemon-local append-only JSONL record of who created or changed what, through which channel, with actor/session, target, timestamp and before/after hashes. Surfaced read-only in the OpenCode pane. Collabora's own change tracking remains authoritative for character-level authorship.

**Desktop sandbox** — The snapshot-revertible guest behind the `desktop` workspace: either a docker VNC container on the daemon host (`runtime: docker`, the local default) or the KVM guest `rls-desktop-1` on vmfarm (`runtime: libvirt`). Its VNC stream stays on loopback and reaches the browser only through the daemon's `/ws/desktop/:id` proxy. Not the same thing as the F08 **UI sandbox**.

**Gitea workspace (`gitea`)** — The fifth center workspace, labelled **Gitea**. It frames the same-origin Gitea instance and falls back to an explicit "open in a new tab" panel when the page origin cannot frame it. Named Gitea, not Forge, so both surfaces use one word.

**Cluster collapse** — The graph's 3D degradation: above `MAX_3D_NODES` (200), link communities and file groups merge into `group · n` cluster stars that keep every source path in `cluster.paths`. Contrast with **truncation**, which drops nodes.

**Preview kind** — Studio's four-way file classification: `markdown`, `html-source`, `text` and `unsupported`. An unsupported binary disables the editor and shows a pointer to the Files pane or Gitea instead of rendering bytes as prose.

**Desktop workspace (`desktop`)** — The F10 center workspace that mounts the `vm-display` view with a full-height noVNC canvas over the vmfarm sandbox. It is additive; the `vm` workspace stays the office surface.

**Driver** — The party currently holding input on a seat. Human input suspends AI input; a release control returns driving to the human.

**gh-\* token** — A CSS variable (`--gh-accent`, `--gh-panel`, …) defined in `src/styles/main.css` and `config/theme.json`. Tailwind's `gh-*` palette reads the `-rgb` variant so opacity modifiers keep working.

**Guest** — The OS or container instance inside a Desktop sandbox.

**Golden snapshot** — The named `golden` libvirt snapshot of `rls-desktop-1`; the clean baseline the cockpit's restore action returns to. Creating another snapshot must not use `--atomic` on this libvirt/QEMU pair.

**Graph styler** — The header **Style** panel over `config/graph.json`. It edits the classic token style and the `starmap` block for global defaults or the active repo, and **Reset scope** clears that layer. Overrides live in `rls-ui:config`, not a second store.

**Inspector** — The node-detail sub-component of the file explorer / graph showing outgoing links and backlinks for the selected file. Not a standalone view.

**Starmap** — The default 2D graph renderer: deterministic rank-biased layout, parallax starfield, degree-sized glow stars, curved edges with outgoing-only flow and decluttered labels. The 3D orbit stays a separate mode; `config/graph.json` chooses the palette, density, motion, labels, flow and Rank/live-physics layout. The classic 2D renderer remains the measured fallback.

**LeafNode** — A terminal node in a workspace tree: `{ type: 'leaf', view, shared?, state?, title? }`. `view` names an entry in `VIEW_REGISTRY`.

**OpenCode pane** — The right-hand 32% pane hosting the agent conversation, current cwd/focus and quick prompts. `shared: true` in config means it is reused across workspaces. F10 adds a read-only activity subsection over the **Attribution ledger**.

**Repo default** — The checked-in `config/*.json` baseline, treated as the source of truth. Local overrides never replace view source.

**Seat** — One attached participant identity, human or AI, with a stable id and display name. A human seat derives its display name from the daemon host's local account with an optional config override; an AI seat gets a configured label plus its OpenCode session id.

**Show me** — The literal user phrase that switches the assistant from **API mode** to **Visual mode** on the active document or Desktop sandbox, using the `computer-user` skill.

**Save to repo** — Dev-only action (Vite middleware `/__rls/config`) that writes the merged layout/theme/snippets back to `config/*.json`. Static builds export JSON instead.

**Shared leaf** — A leaf present in every workspace (file explorer, OpenCode). Switching workspace swaps only the center; the outer leaves stay mounted.

**SplitContainer** — The single config-driven component (`src/split-container.ts`) that renders a `SplitNode`, its pane wrappers and its absolutely positioned handle overlays.

**SplitNode** — A workspace-tree node: `{ type: 'split', direction, ratio[], limits?, children[] }`. `ratio` sums to 1; `limits` are `[min, max]` pairs applied during drag rebalancing.

**Splitter / handle** — The draggable boundary overlay between two panes. Pointer-capture drag, live HUD, drag shield, double-click reset. Carries `data-splitter` derived from the split id and child index.

**Studio** — A center workspace for document editing: Markdown source, live rendered preview, AI diff banner and a live UI component sandbox. Has sub-modes **Docs** and **UI**.

**UI sandbox** — The F08 Studio preview iframe for `.html`/`.htm` files, rendered with `sandbox="allow-scripts"` and no `allow-same-origin`. It is not a **Desktop sandbox**.

**TabsNode** — A workspace-tree node grouping leaves as tabs: `{ type: 'tabs', currentTab?, children[] }`. Phase 1 mounts the first child; deeper tab handling is deferred.

**Local data plane** — The `192.168.178.0/24` LAN/WiFi path between `raxxar`, `agx64`, `agx32` and `vmfarm`. Telemetry agents and local services use it directly; the `10.66.0.0/24` WireGuard fabric is for remote/phone access. The `agx32`↔`agx64` Ethernet link carries SparkNet `wg1`, not this management fabric.

**TelemetryProvider** — Interface in `src/data/telemetry.ts` (`sample`, `subscribe`, `start`, `stop`). `SimulatedTelemetryProvider` keeps the offline strip alive; `WebSocketTelemetryProvider` is the live implementation behind the daemon capability.

**Telemetry strip** — The 38 px shell chrome across the top with four cluster pills (`raxxar`, `agx32`, `agx64`, `vmfarm`) and a click-to-expand detail popover.

**View / ViewDefinition** — A mountable panel implementing `id`, `mount(container, ctx)`, `update?`, `unmount?` (`src/views/registry.ts`). Seven views exist today: file-explorer, graph, terminal, studio, vm, `vm-display`, opencode. F10 adds `vm-display` by registration, not a shell switch.

**Visual mode** — Work done through the `computer-user` observe → aim → act → verify loop on a screen: a headless browser frame for Collabora, or the noVNC framebuffer for a Desktop sandbox. Entered on **"show me"**; retains the skill's hard stops on unobserved or destructive actions.

**ViewContext** — The object passed to `mount`: current workspace/config plus `setWorkspace`, `setThemeOverride`, `resetOverrides` and an event bus (`emit`/`on`).

**Office workspace (`vm`)** — The center workspace retained under the `vm` id for compatibility. It embeds the Collabora CODE editor for a DOCX from the shared repository, with a document selector and an "Open in tab" action. F10 keeps Collabora in this standalone instance; it is never moved into a Desktop sandbox.

**Workspace tree** — The Obsidian-style `split → tabs → leaf` structure in `config/workspaces.json` that describes a named workspace's layout.

**Collabora CODE** — ARM-native office server (`collabora/code:latest-arm64`) on `agx64`. Serves the in-browser editor and publishes discovery metadata; no editor revision hash is checked into the repo.

**WOPI host** — Small Python-stdlib service that owns the shared DOCX directory, implements the WOPI file operations, lists files at `/manifest.json`, and proxies Collabora discovery with CORS so the cockpit can resolve the editor URL at runtime.

**WOPI lock** — The lock Collabora places on a document while a human is editing it. `rls-doc` checks `GET_LOCK` before every write and exits non-zero rather than overwriting an open document.

**rls-doc** — The Python-stdlib CLI (`tools/rls-doc/rls-doc`) and matching agent skill for file-level DOCX reads and writes through the WOPI host. It is not a live-cursor integration.

**Office repository** — A cockpit repository whose tree comes from the WOPI host's `/manifest.json` at runtime instead of a checked-in mock. Its documents also become graph nodes.

**Office config** — The `office` section of `rls-ui:config`: `editorBaseUrl`, `wopiBaseUrl`, `manifestUrl` and `document`. Editable in Settings; a reload applies it, no rebuild needed.
