# Real-Life Spark UI — master feature index

- Date: 2026-11-23
- Revised: 2026-11-25 — F10 hold lifted; see [2026-11-25-f10-collaborative-desktop-sandbox-design.md](2026-11-25-f10-collaborative-desktop-sandbox-design.md) and ADR 0019.
- Status: approved spec catalog (Approach A)
- Source of ideas: the original Gemini conversation, `docs/conversation.md`
  (share `https://share.gemini.google/teMP6URAzUHt`, canonical `82b9df0ba87e`, 2026-11-22).
- Layout contract: `docs/spec.md`. Decisions: `docs/adr/`. Vocabulary: `GLOSSARY.md`.
- Tickets: [2026-11-23-ticket-backlog.md](2026-11-23-ticket-backlog.md) (filed 2026-11-23; the GitHub URLs below are historical
  archive links, the canonical tracker is Gitea `reallife-spark/rls-ui`).

This index is the constitution for building out every feature from the original Gemini
session. Each feature track has its own design spec in this directory. Specs are written
so an implementing agent can pick one up without re-reading the conversation.

## Locked decisions (2026-11-23)

1. **Office panel is the collaborative work surface.** The `vm` workspace keeps hosting
   Collabora CODE: the assistant does work there and the user edits manually. This is the
   accepted stand-in for the conversation's "work together on documents" slot. See F09.
2. **F10 hold lifted (2026-11-25).** The virtual-desktop track is now the collaborative
   Desktop sandbox: per-seat Collabora identity, local Docker containers on `raxxar`, noVNC,
   `computer-user` visual mode and an attribution ledger. It is specified and ready to build;
   issue #13 keeps its existing label/state until implementation lands. The old deferred spec
   is historical context only.
3. **Backend home: a lightweight Go daemon inside `rls-ui`.** Per the `AGENTS.md`
   engineering boundary. The frontend stays framework-free (ADR 0003); the daemon serves
   filesystem, PTY, telemetry and OpenCode-proxy seams. See F01. Tauri v2 and reusing
   SparkNet `gospark` were considered and set aside for now.
4. **Spec organization: Approach A.** Per-feature specs + this master index; each wiring
   track maps to one ticket. Built features get a verification checklist, not new build
   tickets.

## Architecture invariants every spec must respect

From `AGENTS.md` and ADRs 0001–0009. A spec that breaks one of these is invalid.

- Three-column shell `18% / 50% / 32%`; cockpit center `75% / 25%`; 38 px telemetry strip
  with nodes `raxxar`, `agx32`, `agx64`, `vmfarm`. Defaults in `config/workspaces.json`.
- **One** config-driven `SplitContainer` (`src/split-container.ts`); absolutely positioned
  handles, drag shield, live % HUD, double-click reset. No bespoke splitters.
- Three named workspaces today (`cockpit` / `studio` / `vm`); F10 adds a fourth `desktop`
  workspace. `file-explorer` and `opencode` leaves are `shared` and stay mounted; switching
  swaps only the center.
- Every view implements `ViewDefinition` (`id`, `mount`, `update?`, `unmount?`) in
  `src/views/registry.ts`. Add views by registering, never by a new switch in `shell.ts`.
- `config/*.json` is the runtime source of truth; `localStorage` key `rls-ui:config` holds
  overrides only; **Reset to repo default** clears them. Never persist view source in the
  browser. No hardcoded host/port/revision in `src/`.
- Dark GitHub-like `gh-*` palette, Inter / JetBrains Mono. Tailwind compiled at build time;
  no CDN. Framework-free plain DOM (ADR 0003).
- `dist/` committed; Vite `base: './'`. No backend daemon is required for the offline
  `npm run check` gate — live features must degrade to mock when their backend is absent.
- Office bridge security model: private-interface bind, no auth layer. The `rls-local` token
  is the current fixed WOPI protocol parameter; F10 replaces it with a per-seat, per-document
  non-secret token while keeping the same no-credential posture. New daemon seams follow the
  loopback/private-bind posture (F01).

## Feature inventory

Status legend: ✅ built (verify only) · 🟡 mocked (wire to live backend) · ⬜ not built ·
🔀 deferred.

### Built — verification checklist (no new build tickets)

These already work and are covered by `scripts/smoke.mjs`. Regression coverage, not new
features. Hardening gaps are called out and routed to a track where noted.

| Capability | Where | Existing coverage | Hardening gap |
|---|---|---|---|
| Shell 18/50/32, 75/25, 38px strip, dark theme | `shell.ts`, `markup.ts`, `config/` | smoke: ratios, header height, geometry | — |
| Resizable splitters (capture, shield, HUD, dbl-click reset, limits) | `split-container.ts`, `workspace.ts` | smoke: 3 cockpit splitters, studio splitter | Global **Reset Split** does `location.reload()`; make in-place if cheap |
| Mode switcher (cockpit/studio/vm, keyboard tablist) | `shell.ts` | smoke: switching, aria-selected | — |
| Config / Settings / persistence / export / save-back | `persistence.ts`, `config.ts`, `shell.ts` | smoke: theme override + reset, save-back degradation | — |
| Graph rendering: 2D force, 3D projection, drag/zoom/hover/focus, isolate, arrows, counts | `views/graph.ts`, `data/graph-data.ts` | smoke: node/edge count | Interactive 3D orbit → **F04**; real edges → **F03** |
| Office bridge: Collabora + WOPI + `rls-doc` + office repo/graph | `views/vm.ts`, `data/office.ts`, `deploy/office/`, `tools/rls-doc/` | 16 collab checks + manual two-browser gate | Assistant→office loop → **F09** |
| Tabs schema | `types.ts`, `config/workspaces.json` | schema present | Phase 1 mounts first child only; full tab switching deferred (ADR 0001) — not in original conversation, keep deferred |

### Wiring & new tracks — one spec + one ticket each

| ID | Feature | Status | Spec | Depends on |
|---|---|---|---|---|
| F01 | Backend daemon seam (Go, in `rls-ui`) | ⬜ | [2026-11-23-f01-backend-daemon-seam-design.md](2026-11-23-f01-backend-daemon-seam-design.md) | — |
| F02 | File explorer: live filesystem index + repo registry | 🟡→⬜ | [2026-11-23-f02-file-explorer-live-index-design.md](2026-11-23-f02-file-explorer-live-index-design.md) | F01 |
| F03 | Graph: real relationships (wikilinks + Tree-sitter), path ids | ⬜ | [2026-11-23-f03-graph-real-relationships-design.md](2026-11-23-f03-graph-real-relationships-design.md) | F01, F02 |
| F04 | Graph: interactive 3D orbit + rendering hardening | 🟡 | [2026-11-23-f04-graph-3d-orbit-design.md](2026-11-23-f04-graph-3d-orbit-design.md) | — (frontend only) |
| F05 | Terminal: real PTY via xterm.js | 🟡 | [2026-11-23-f05-terminal-pty-design.md](2026-11-23-f05-terminal-pty-design.md) | F01 |
| F06 | OpenCode pane: live agent (REST + SSE) | 🟡 | [2026-11-23-f06-opencode-live-agent-design.md](2026-11-23-f06-opencode-live-agent-design.md) | F01 |
| F07 | Telemetry: live WebSocket feed + real sparklines + detail popover | 🟡 | [2026-11-23-f07-telemetry-live-feed-design.md](2026-11-23-f07-telemetry-live-feed-design.md) | F01 |
| F08 | Studio: file-backed docs + hot-reload + real diffs + UI sandbox | 🟡 | [2026-11-23-f08-studio-file-backed-design.md](2026-11-23-f08-studio-file-backed-design.md) | F01, F06 |
| F09 | Office: wire the assistant into the collaborative surface | 🟡 | [2026-11-23-f09-office-assistant-loop-design.md](2026-11-23-f09-office-assistant-loop-design.md) | F01, F06 |
| F10 | Collaborative desktop sandbox: per-seat Collabora identity, noVNC + `computer-user` + takeover + ledger | 🟡 implemented | [2026-11-25-f10-collaborative-desktop-sandbox-design.md](2026-11-25-f10-collaborative-desktop-sandbox-design.md) | F01, F02, F06, F09 |

### Filed issues (2026-11-23)

Filed on the Gitea daily forge at `reallife-spark/rls-ui`; the GitHub links in the table below are historical archive URLs. F10 still carries the historical
`deferred` label and remains OPEN; the hold was lifted in the 2026-11-25 design and the feature was
implemented inline that day. No issue body or label was changed. Two-browser author sync and live
human takeover remain manual sign-offs before the ticket is closed.

| Track | Issue | Track | Issue |
|---|---|---|---|
| F01 | [#4](https://github.com/reallife-spark/rls-ui/issues/4) | F06 | [#9](https://github.com/reallife-spark/rls-ui/issues/9) |
| F02 | [#5](https://github.com/reallife-spark/rls-ui/issues/5) | F07 | [#10](https://github.com/reallife-spark/rls-ui/issues/10) |
| F03 | [#6](https://github.com/reallife-spark/rls-ui/issues/6) | F08 | [#11](https://github.com/reallife-spark/rls-ui/issues/11) |
| F04 | [#7](https://github.com/reallife-spark/rls-ui/issues/7) | F09 | [#12](https://github.com/reallife-spark/rls-ui/issues/12) |
| F05 | [#8](https://github.com/reallife-spark/rls-ui/issues/8) | F10 (hold lifted) | [#13](https://github.com/reallife-spark/rls-ui/issues/13) |

Note: pre-existing issue [#2](https://github.com/reallife-spark/rls-ui/issues/2) ("GenOffice office
suite…") was **closed as superseded** on 2026-11-23 (`superseded` label; `ready-for-agent` removed)
with a comment linking ADR 0009 and the successor tickets F09/F02/F03/F10. GenOffice was replaced by
ADR 0009 (Collabora) because its Linux builds are x86_64-only on an aarch64 host.

## Sequencing

```
F01 backend seam ──┬─> F02 FS index ──> F03 graph data
                   ├─> F05 terminal PTY
                   ├─> F06 OpenCode live ──┬─> F08 Studio file-backed
                   │                       └─> F09 office assistant loop
                   └─> F07 telemetry feed
F04 3D orbit ........ independent (frontend only)
F10 desktop sandbox .. next track: identity + ledger -> desktop seam -> visual mode -> gates
```

Recommended order: F01–F09 are built and reviewed; **F10 is next**, starting with per-seat
Collabora identity and the attribution ledger, then the local Docker desktop seam, then
`computer-user` visual mode and the gated checks.

## Verification gates (unchanged)

- `npm run check` = unit tests → `tsc --noEmit` → `vite build` → headless smoke. Must stay
  green **offline** with no daemon and no office host.
- `RLS_SMOKE_URL=… npm run smoke` verifies a deployed build (same 38 checks).
- `npm run smoke:collab` adds 16 office checks (54 total) when the office host is up.
- Python suites: `python3 -m unittest discover -s deploy/office` and `-s tools/rls-doc`.
- Live human sync across two browsers is a **manual release gate**, not a headless assertion; F10
  extends it to assert distinct authors.
- F10 adds `npm run smoke:desktop` (gated on local Docker, clear skip otherwise) and an extended
  `npm run smoke:office` with stubbed per-seat identity and ledger assertions. The 49-check offline
  gate is unchanged.
- Every wiring spec adds smoke assertions for its new behaviour and a mock-fallback path.

## Filing the tickets

`gh` auth was expired when this catalog was written (`gh auth status` → invalid token).
After `gh auth login -h github.com`, file each issue from
[2026-11-23-ticket-backlog.md](2026-11-23-ticket-backlog.md). File F10 with a `deferred`/`hold` label and do not schedule
it for implementation yet.