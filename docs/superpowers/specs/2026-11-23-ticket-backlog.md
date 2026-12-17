# Ticket backlog — Real-Life Spark UI feature build-out

- Date: 2026-11-23
- Status: **filed 2026-11-23** on the Gitea daily forge at `reallife-spark/rls-ui` — F01=#4,
  F02=#5, F03=#6, F04=#7, F05=#8, F06=#9, F07=#10, F08=#11, F09=#12, F10=#13 (`deferred`).
  The `gh` commands below are retained as the historical filing record; Gitea is now canonical and
  GitHub is archive/upstream only.
- Catalog: `2026-11-23-feature-index.md`. One ticket per wiring/new track (F01–F10). Built features
  are verification-only and get **no** new build ticket.
- Repo: `reallife-spark/rls-ui`.

## How to file

1. Re-authenticate: `gh auth login -h github.com`.
2. Create the labels once (idempotent; `|| true` ignores "already exists"):

```bash
for l in enhancement backend frontend office deferred; do
  gh label create "$l" --repo reallife-spark/rls-ui --force || true
done
```

3. File each ticket below in the recommended order. Each command is self-contained (heredoc body).
4. **F10 is deferred** — file it with the `deferred` label and do **not** schedule it for
   implementation until the user lifts the hold.

Recommended filing/build order: **F01 → F02 → F03**, then **F06 → F09**, then **F05 / F07 / F08**,
with **F04** anytime. **F10 last, on hold.**

Every ticket inherits the catalog invariants: framework-free frontend (ADR 0003), one
SplitContainer, config as source of truth, and **offline `npm run check` must stay green with the
daemon absent** (each live feature falls back to its existing mock).

---

## F01 — backend daemon seam

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F01: backend daemon seam (lightweight Go daemon in rls-ui)" \
  --label "enhancement,backend" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f01-backend-daemon-seam-design.md
Depends on: none (prerequisite for F02/F03/F05/F06/F07/F08/F09).

Introduce ONE optional lightweight Go daemon (proposed server/, own go.mod) that owns the
filesystem, PTY, telemetry and OpenCode-proxy seams. Loopback-only bind, no auth layer
(office-bridge precedent, ADR 0009). Versioned surface: GET /health (+capabilities), and
namespaced endpoints the feature tracks extend. Frontend gains a single DaemonClient seam
(src/data/daemon.ts) that probes /health and falls back to mock when absent.

Scope:
- server/ Go module, single static binary, loopback bind, GET /health + capability scaffold.
- config/daemon.json checked-in default + Settings input; no hardcoded address in src/.
- DaemonClient availability/capability negotiation; mock fallback when absent.

Acceptance:
- go build ./... succeeds; /health returns ok + capabilities.
- Daemon stopped => app behaviourally identical to today; all 38 smoke checks pass.
- Daemon up + baseUrl set => DaemonClient.available true; Settings edits persist to rls-ui:config.
- npm run check green offline; tsc --noEmit passes with the new daemon config type.

Verify: tests/daemon.test.ts (fallback logic), smoke daemon-absent assertion, go vet/build.
Do not implement feature endpoints beyond /health here; F02-F09 own their payloads.
EOF
)"
```

## F02 — live file explorer

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F02: file explorer — live filesystem index + repo registry" \
  --label "enhancement,backend,frontend" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f02-file-explorer-live-index-design.md
Depends on: F01.

Replace hardcoded repo trees with a real filesystem index served by the daemon, defaulting
to ~/home, re-indexing on cd/repo-switch and on fsnotify changes. Keep the office repo backed
by the WOPI manifest. Move node identity from filename-label to repo-relative path.

Scope:
- Daemon: GET /api/repos, GET /api/repos/:id/tree (FileNode[] + path), WS /ws/files events.
- Repo roots from config (not a literal list); RepoProvider seam (live vs mock fallback).
- switchRepository / terminal cd re-scope + graph:refresh; fsnotify re-renders tree.

Acceptance:
- Daemon up + ~/home configured => real tree; expand shows real children; focus sets inspector.
- cd <repo> re-scopes explorer + graph; on-disk file change updates tree within ~1s.
- Daemon stopped => identical mock explorer; 38 smoke checks pass; office repo unchanged.
- No hardcoded repo roots in src/.

Verify: RepoProvider fallback + path-keyed focus unit tests; gated --daemon smoke.
EOF
)"
```

## F03 — real graph relationships

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F03: graph — real relationships (wikilinks + Tree-sitter), path ids" \
  --label "enhancement,backend,frontend" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f03-graph-real-relationships-design.md
Depends on: F01, F02.

Replace SYNTHETIC edges (target=(i*7+3)%n in data/graph-data.ts) with real relationships parsed
from the active repo, so outgoing links/backlinks mean what the conversation promised. Rendering
and interaction stay as-is; this track supplies real data + path identity.

Scope:
- Daemon: GET /api/repos/:id/graph -> {nodes,links}. Parse Markdown [[wikilinks]] + relative links;
  Tree-sitter code imports; resolve to repo-relative paths.
- Stable path ids (fix duplicate-basename collisions); path<->render-index map.
- GraphProvider seam (live vs synthetic mock); inspector/isolate use real neighborhood.

Acceptance:
- Known-wikilink repo shows exactly those edges; inspector lists match actual links.
- Code import edges appear; same-basename files in different folders are distinct nodes.
- Daemon stopped => synthetic mock unchanged; 13 nodes/18 edges mock assertion holds; 38 checks pass.

Verify: wikilink/import/path-id unit tests; fixture repo + gated --daemon exact-edge assertion.
EOF
)"
```

## F04 — interactive 3D orbit

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F04: graph — interactive 3D orbit + rendering hardening" \
  --label "enhancement,frontend" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f04-graph-3d-orbit-design.md
Depends on: none (frontend only; pairs with F03 but does not require it).

Today 3D is a fixed-angle projection: cam.rotX/rotY never change interactively. Make 3D a true
drag-to-orbit and fix node-drag in 3D, without adding a 3D framework (ADR 0003 plain canvas).

Scope:
- Drag empty canvas in 3D => orbit (horizontal->rotY, vertical->rotX, clamped). Node drag still
  moves the node (inverse-project screen delta into the camera plane).
- Wheel zoom unchanged (0.3-3); recenter also resets orbit. 2D byte-for-byte unchanged.

Acceptance:
- Orbit drag changes cam.rotX/rotY live; node drag moves the node, not the camera, at any angle.
- 2D, isolate, hover, focus, stats unchanged; all 38 smoke checks pass.
- No new dependency; still plain canvas.

Verify: orbit-math + inverse-projection unit tests; scripted orbit-drag smoke assertion.
EOF
)"
```

## F05 — real terminal PTY

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F05: terminal — real PTY via xterm.js" \
  --label "enhancement,backend,frontend" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f05-terminal-pty-design.md
Depends on: F01.

Replace the simulated command parser with a real shell (xterm.js + daemon PTY over WebSocket) at
the active repo cwd. Keep the cockpit convenience commands (cd/graph/studio/vm/focus) via an
intercept layer or shell aliases. Fall back to the existing simulated parser when the daemon is absent.

Scope:
- Daemon: WS /ws/pty (creack/pty), resize/SIGWINCH; spawn at active cwd; close on unmount.
- Frontend: @xterm/xterm + fit addon (self-hosted, no CDN); PtyProvider seam (live vs simulated).
- cd re-scopes explorer/graph (OSC 7 or pwd hook); cockpit commands still drive the UI.

Acceptance:
- Daemon up => real shell: echo/ls/pipes/ANSI work; resize fits pane.
- cd <repo>, graph 3d, studio, vm, focus still drive the UI.
- Daemon stopped => identical simulated parser; 38 smoke checks pass; no CDN in bundle.

Verify: command-layer + fallback unit tests; gated --daemon echo round-trip.
EOF
)"
```

## F06 — live OpenCode pane

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F06: OpenCode pane — live agent (REST + SSE)" \
  --label "enhancement,backend,frontend" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f06-opencode-live-agent-design.md
Depends on: F01. Enables F08 (Studio diffs) and F09 (office loop).

Connect the always-visible right pane to a real local OpenCode server instead of canned keyword
replies. Primary: Option A (daemon proxies opencode serve --port 4096 at /opencode/*, preserving
SSE). Alternative: Option B (embedded TUI via F05 PTY). Confirm endpoint/event names against the
installed OpenCode version before wiring.

Scope:
- Session scoped to active repo cwd; POST prompts; subscribe GET /event (SSE); render streaming
  message.part.updated; surface permission.asked with approve/deny.
- On file-edit events emit file:edited (consumed by F08/F09). OpenCodeProvider seam (live vs simulated).
- cwd/focus badges stay synced; shared pane keeps scroll across workspace switches.

Acceptance:
- OpenCode + daemon up => real streamed response; session cwd matches active repo.
- Permission approve/deny reaches the server; agent file edit emits file:edited.
- No daemon/OpenCode => identical canned replies; 38 smoke checks pass; no hardcoded address.

Verify: provider-fallback + SSE part-assembly unit tests; gated --opencode round-trip (or SSE fixture).
EOF
)"
```

## F07 — live telemetry feed

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F07: telemetry — live WebSocket feed + real sparklines + detail popover" \
  --label "enhancement,backend,frontend" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f07-telemetry-live-feed-design.md
Depends on: F01.

Implement WebSocketTelemetryProvider against WS /ws/telemetry (daemon aggregates tegrastats,
DCGM/NVML, /proc/stat). Replace decorative static sparkline bars with real rolling history, and
enrich the popover with per-core loads, running processes and thermal-throttle state. Keep the
38px strip, four node ids, and pill/popover interaction unchanged.

Scope:
- WebSocketTelemetryProvider (TelemetryProvider seam unchanged); reconnect/backoff + stale indicator.
- Extend ClusterSample additively: cores[], processes[], throttled, rolling history.
- Real sparklines; popover adds cores/processes/throttle alongside CPU/GPU/MEM/TEMP/VRAM.

Acceptance:
- Daemon + agents up => real CPU/GPU match nodes; sparklines reflect real history.
- Popover shows per-core loads, processes, throttle; socket drop shows offline + reconnects.
- Daemon stopped => identical simulated strip; 38 checks pass (incl. 38px + four nodes).

Verify: history/reconnect/fallback unit tests; gated --daemon live-sample + popover assertion.
EOF
)"
```

## F08 — file-backed Studio

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F08: Studio — file-backed docs + hot-reload + real diffs + UI sandbox" \
  --label "enhancement,backend,frontend" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f08-studio-file-backed-design.md
Depends on: F01, F06.

Bind Studio to real files: load/save via the daemon, hot-reload on fsnotify/agent changes in <50ms,
and show REAL agent diffs (Accept Patch / Revert) instead of the canned requestDocEdit string.
Live UI sandbox in a sandboxed iframe that reloads on change. DOCX stays with Collabora (F09).

Scope:
- studio-files seam: GET /api/files/:repo/*path read/write; WS /ws/files subscribe; conflict-safe.
- Consume file:edited (F06) + tree:updated (F02); real diff banner with Accept/Revert writing the file.
- Optional richer renderer (Milkdown/TipTap) or PDF.js, self-hosted; custom renderer = offline fallback.

Acceptance:
- Open real Markdown => actual content; edits save to disk (daemon present).
- External/agent change hot-reloads source+preview <50ms, preserves scroll, no silent clobber.
- Agent diff Accept writes file / Revert discards; UI file reloads in sandboxed iframe.
- Daemon stopped => identical sample/canned behaviour; 38 smoke checks pass; no CDN.

Verify: conflict/diff/fallback unit tests; gated --daemon hot-reload + diff-Accept assertion.
EOF
)"
```

## F09 — office assistant loop

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F09: office — wire the assistant into the Collabora work surface" \
  --label "enhancement,backend,frontend,office" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f09-office-assistant-loop-design.md
Depends on: F01, F06. Office bridge itself is already live.

Close the loop so the assistant can create/append office documents FROM the OpenCode pane and they
appear live in Collabora, while a human editing holds the WOPI lock and the assistant refuses to
clobber it. Reuse rls-doc's GET_LOCK -> PutFile/create logic; NO force path. This is the product
promise the user explicitly chose to keep.

Scope:
- Daemon: POST /api/office/create + /api/office/:doc/append wrapping WOPI lock+write (or shell to
  rls-doc); returns {ok, locked?, error?}. Office quick actions in the pane.
- Surface the lock message in the UI when a human holds the lock; refresh office repo+graph from
  the manifest after a write (office:refresh). Endpoints stay config-driven.

Acceptance:
- Office + daemon up => assistant create/append produces real DOCX visible in selector/explorer/graph/editor.
- Human holds lock => assistant write refused with lock message; no write occurs.
- Manual human editing still works and blocks assistant writes (two-browser manual gate).
- Office/daemon absent => identical simulated reply; 38 checks pass; 16 collab checks pass when up.
- No force-write path; no credential added.

Verify: extend smoke:collab with assistant-write + lock-refusal scenarios; Python suites; manual gate.
EOF
)"
```

## F10 — VM display (DEFERRED / HOLD)

```bash
gh issue create --repo reallife-spark/rls-ui \
  --title "F10: VM display — noVNC/WebRTC desktop + AI GUI control + takeover (DEFERRED)" \
  --label "enhancement,backend,frontend,deferred" \
  --body "$(cat <<'EOF'
Spec: docs/superpowers/specs/2026-11-23-f10-vm-display-design.md
Depends on: F01 (and realistically F06). STATUS: DEFERRED — spec + ticket only. DO NOT IMPLEMENT
until the user lifts the hold. Must not block F01-F09.

The conversation's interactive virtual-desktop display for vmfarm: watch a real KVM/QEMU (or
container) desktop while the AI drives visible GUI sequences, with human takeover at any moment.
Deferred because the user kept Collabora office as the collaborative surface (ADR 0008->0009; host
is aarch64). The vm workspace currently hosts office and MUST stay intact.

Scope (future, after hold lifted):
- Desktop stream via noVNC (WebSockets/RFB, HTML5 canvas) or WebRTC (Selkies/GStreamer); config-driven
  proxy endpoint; ARM-compatible or reachable x86 host.
- AI GUI control via a VNC/MCP tool (vnc_mcp / QuickDesk MCP) through live OpenCode (F06).
- Human takeover with clear AI-driving/you-driving indicator; human input supersedes AI.
- Own workspace (proposed id desktop) + registered vm-display view; office (vm) unchanged.

Acceptance (future):
- Reachable vmfarm desktop => live interactive canvas; AI drives visible GUI; human takeover instant.
- Office workspace unchanged (16 collab checks pass); no VM host => clean disconnected state;
  38 offline smoke checks pass; endpoints config-driven; ARM constraint respected.

NOTE: File with the deferred label and keep OUT of the active build queue until the hold is lifted.
EOF
)"
```

---

## After filing

- Record the created issue numbers next to each F-id in `2026-11-23-feature-index.md` (optional).
- Keep F10 out of any active sprint/queue while the `deferred` hold stands.
- Built features (shell, splitters, modes, config, graph rendering, office bridge) need no ticket;
  their hardening gaps are already routed to F03/F04/F09 in the catalog.
