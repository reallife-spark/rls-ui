# Real-Life Spark UI (`rls-ui`)

A three-pane developer cockpit built as a modular Vite + TypeScript app. A drill-down file explorer (24%), a switchable center workspace (52%) and an always-visible OpenCode pane (24%) sit beneath a 38 px telemetry strip. The layout, theme and CSS snippets are **checked-in JSON** — the repo is the runtime source of truth, and the browser only layers local overrides on top.

## Provenance

- Ideas and layout: [Gemini conversation](https://share.gemini.google/teMP6URAzUHt), dated 2026-11-22. Full transcript in [`docs/conversation.md`](docs/conversation.md), distilled spec in [`docs/spec.md`](docs/spec.md).
- Runnable base: `/home/raxxar/Downloads/opencode_graph_ide_prototype.html` — its markup, dark theme and pointer-capture resizers were preserved. The download's JavaScript was truncated; sections 1–7 were completed in this repo before the modular refactor.
- The original single-file app is frozen at [`docs/prototype/index.html`](docs/prototype/index.html) and excluded from the build. `src/views/markup.ts` is now hand-maintained — `scripts/extract-markup.py` refuses to overwrite it because the prototype still describes the pre-F10 simulated VM display.
- GitHub: <https://github.com/reallife-spark/rls-ui> (private).

## Layout

| Pane | Default | Role |
|---|---:|---|
| File explorer | 18% width | Drill-down tree of the active repo; live default is `rls-ui`, with repo selector and node inspector |
| Center workspace | 50% width | Five named workspaces: **cockpit** (graph + collapsible terminal), **studio** (docs/UI), **vm** → *Office* (Collabora), **desktop** (noVNC sandbox), **gitea** → *Gitea* (same-origin forge) |
| OpenCode pane | 32% width | The real OpenCode Desktop UI through the daemon's loopback proxy; the bespoke chat is the offline fallback tab |

The cockpit splits the center 75% graph / 25% terminal. The terminal drawer is collapsed by default and toggled from the center header (or Ctrl+backtick); its PTY session and scrollback survive a hide/show. The graph's default 2D renderer is the wayfinder **starmap**, labelled **Starmap** in the mode switch: a parallax starfield, glow-cached stars sized by degree, a deterministic rank-biased layout, curved edges with midpoint arrowheads, flow only on edges leaving the selected node, and decluttered labels (hidden below 0.22 zoom). Select, drag, zoom, isolate, recenter and the inspector are unchanged; motion respects `prefers-reduced-motion`, and a sustained missed frame budget falls back to the classic 2D renderer. The header **Style** panel edits the classic token style and the `graph.starmap` block — Wayfinder/Token palette, star density, motion, star labels, edge flow and Rank (frozen) or live-physics layout — for global defaults or the active repo's override; **Reset scope** returns to `config/graph.json`. Zoom buttons, wheel and pinch share a 0.15–4 readout, and **Recenter** fits the active 2D layout. The interactive 3D orbit is unchanged: drag empty canvas to rotate the camera, drag a node to move it in the camera plane, scroll to zoom, and use **Recenter** to restore the default orbit. The graph collapses link communities above 200 nodes for the 3D camera and refuses 2D physics above 160 nodes, reporting both in the HUD instead of dropping or half-simulating nodes. Selection flies the camera in, posts a ripple to neighbours, and the star map adds depth-scaled stars, comet tails, a palette nebula and a periodic shooting star. The studio splits doc source / live preview 50/50 and binds the first file of the active repo on mount. Every split is rendered by one config-driven `SplitContainer`; handles are absolutely positioned on pane boundaries, draggable with pointer capture, show a live percentage HUD and drag shield, and reset on double-click.

## SSH monitors

The `+` at the right edge of the telemetry strip opens a small SSH form (host,
user, port, label, monitor). `Auto` selects `jtop` for `agx*` and `htop` for
everything else; the allowlist is `htop`, `jtop`, `top`. Starting a target
opens the cockpit terminal drawer and runs `htop` locally or
`ssh -t <target> '<monitor>; exec bash -l'` remotely. The four telemetry pills
also expose a **Monitor** button in their detail popover.

Targets live in `config/monitor.json`; additions are browser overrides and
**Save to repo** writes them back. The SSH shell runs as the daemon's
`pty.user` (default `raxxar`), not root.

## Telemetry agents

The daemon samples `raxxar` from `/proc`; `agx32`, `agx64` and `vmfarm` run the
read-only agent in `tools/telemetry-agent/` on port 8790. See its README for
deployment and rollback.

## Architecture at a glance

- `config/workspaces.json` — Obsidian-style `split → tabs → leaf` tree for `cockpit`, `studio`, `vm` and `desktop`; ratios, limits and shared leaves.
- `config/theme.json` — the `gh-*` palette tokens; `config/snippets/` holds optional CSS.
- `src/views/registry.ts` — six `ViewDefinition`s (`id`, `mount`, `update?`, `unmount?`).
- `src/split-container.ts` — one generic splitter for every horizontal and vertical split.
- `src/persistence.ts` — deep-merges repo config with `localStorage` key `rls-ui:config`.
- `src/data/telemetry.ts` — `TelemetryProvider` seam: simulated offline, or a live `WS /ws/telemetry` feed with 24-sample history, backoff and a stale flag when the daemon advertises `telemetry`.
- `config/daemon.json` + `src/data/daemon.ts` — live loopback daemon base URL (`127.0.0.1:8787`), availability probe and repo roots; the checked-in config is live and falls back to mock when the probe fails.
- `config/monitor.json` + `src/data/monitor.ts` — SSH monitor defaults, host-pattern monitor selection and the validated command builder for the header `+`.
- `tools/telemetry-agent/` — read-only Python sampler for the three remote nodes; `GET /` returns the daemon's `telemetrySample` shape.
- `src/data/live-repos.ts` — `RepoProvider` seam; the daemon registry/tree/WS stream is preferred when the `files` capability is present, otherwise the checked-in mock registry serves offline.
- `src/data/graph-provider.ts` — `GraphProvider` seam; real path-id edges replace the synthetic graph when the daemon advertises `graph`.
- `config/graph.json` + `src/data/graph-style.ts` — graph presentation defaults: the classic token style and the `starmap` block, with per-repo override layers; colours stay named `gh-*` tokens.
- `src/data/starmap.ts` — pure star-map math and settings: palettes, degree, cycle-guarded rank, deterministic rank-biased layout, camera fit, label budget and the measured fallback rule.
- `src/views/starmap-renderer.ts` — canvas star renderer: parallax starfield, sprite-cached glow/core stars, curved edges, outgoing flow, selection flare and decluttered labels.
- `src/data/opencode-client.ts` — `OpenCodeProvider` seam: live REST + SSE through the daemon, or the unchanged canned-reply fallback offline.
- `src/data/office-client.ts` — `OfficeClient` seam: create/append through the daemon's office capability, or no network at all offline.
- `src/data/pty.ts` — `PtyProvider` seam: a self-hosted xterm live shell over the daemon's `WS /ws/pty`, or a no-op provider offline; no WebSocket address is hardcoded in `src/`.
- `src/data/studio-files.ts` — `StudioFileProvider` seam: real text files through the daemon's `GET`/`POST /api/files/*` and `WS /ws/files`, or a no-op in-memory provider when the daemon is absent; `src/data/studio-diff.ts` derives banner diffs from actual before/after content.
- `server/` — optional Go daemon (own module): `GET /health`, repo registry/tree/graph endpoints, the lazy `GET /api/repos/:id/dir?path=` listing used by the phone Files pane (one level, with `link` targets for symlinks), F08 `GET`/`POST /api/files/*`, `WS /ws/files`, `WS /ws/pty`, `WS /ws/telemetry`, the loopback-only `/opencode/api/*` proxy and the F09 `/api/office/*` write endpoints.
- `dist/` — committed static build (Vite `base: './'`, so it works from any path).

Decisions are recorded in [`docs/adr/`](docs/adr/); domain terms in [`GLOSSARY.md`](GLOSSARY.md).

## Run it

```bash
npm install
npm run dev      # http://localhost:5173 — Save to repo is enabled here
npm run check    # unit tests → tsc --noEmit → vite build → headless smoke
npm run build    # writes dist/ (committed)
npm run preview  # static-serve dist/
```

`npm run check` writes a verification screenshot to `/tmp/opencode/rls-ui-preview.png`. In a static build the Settings panel offers **Export JSON**; **Save to repo** is dev-only (a small Vite middleware writes back to `config/*.json`) and reports a clear failure on a static host.

### Optional Go daemon

The daemon is not required by `npm run check`, `npm run build` or the static deploy. It binds loopback only (`127.0.0.1:8787` by default; override with `RLS_DAEMON_ADDR` or `-addr`) and serves `GET /health`, the config-driven repo registry/tree endpoints, `GET /api/repos/:id/graph` (wikilinks and code imports as path-id edges), and a debounced `fsnotify` event stream on `WS /ws/files`. It also serves `WS /ws/pty`: a real bash shell scoped to a configured repo root, used by the cockpit's live terminal, and `WS /ws/telemetry`: config-driven node samples with reported detail and a `telemetry` capability. Repo roots and telemetry nodes are data in `config/daemon.json`; `~/home` is the default and resolves on the daemon host. `office` remains backed by the WOPI manifest, not by a daemon root; when `office.wopiBaseUrl` is configured, the daemon also advertises the `office` capability and exposes `POST /api/office/create` and `POST /api/office/{name}/append`.

```bash
cd server
go test ./... && go vet ./...
CGO_ENABLED=0 go build -trimpath -o /tmp/opencode/rls-daemon .   # static binary
/tmp/opencode/rls-daemon                                         # or: go run .
```

`CGO_ENABLED=0` keeps the binary genuinely static; a default cgo build here links against the host libc. Pass `-config /path/to/daemon.json` (or `RLS_DAEMON_CONFIG`) to use a different repo registry.

Build the deployed binary (`/usr/local/bin/rls-daemon`, systemd unit `rls-daemon`) from a **merged `main` commit** and restart the unit afterwards. A binary built from an unmerged branch once shipped an endpoint (`/api/repos/{id}/dir`) that `main` did not contain, so the next ordinary rebuild silently removed it and broke the phone Files pane.

Enable it under **Settings → Daemon (optional)**, set the base URL, then reload. An empty URL or stopped daemon keeps the UI identical to the offline mock. Cross-origin reads and WebSocket upgrades are granted only to loopback browser origins.

The reproducible gated check is `npm run smoke:daemon` from the repo root. It builds the static binary, starts the daemon with the checked-in `config/daemon.smoke.json` rooted at `tests/fixtures/graph-smoke/`, waits for `/health`, runs `npm run smoke -- --daemon`, and stops the daemon. The check verifies a live root renders, an on-disk change re-renders within about a second, the exact fixture edge set appears, the inspector refreshes, file-backed Studio binding/hot-reload/diffs/sandbox, and the live telemetry feed updates pills and popover detail (81 checks). For a manually started daemon, pass `-config config/daemon.smoke.json` from the repo root and run `npm run smoke -- --daemon` (set `RLS_DAEMON_URL` if it is not on the default port). Decision records: [`docs/adr/0010-optional-go-daemon-seam.md`](docs/adr/0010-optional-go-daemon-seam.md), [`docs/adr/0011-live-repo-provider.md`](docs/adr/0011-live-repo-provider.md), [`docs/adr/0012-real-graph-relationships.md`](docs/adr/0012-real-graph-relationships.md), [`docs/adr/0013-interactive-3d-orbit.md`](docs/adr/0013-interactive-3d-orbit.md), [`docs/adr/0014-opencode-live-agent.md`](docs/adr/0014-opencode-live-agent.md), [`docs/adr/0015-office-assistant-loop.md`](docs/adr/0015-office-assistant-loop.md), [`docs/adr/0016-real-terminal-pty.md`](docs/adr/0016-real-terminal-pty.md), [`docs/adr/0017-live-telemetry-feed.md`](docs/adr/0017-live-telemetry-feed.md) and [`docs/adr/0018-file-backed-studio.md`](docs/adr/0018-file-backed-studio.md).

### Hosted multi-user login (live)

`auth.mode=none` remains the default for the loopback single-user daemon. The deployed
cockpit sets `auth.mode="local"` and is served at `https://real-life.dev/ui/`; the app
session (HttpOnly `rls_session`, readable `rls_csrf`, Secure cookies, Origin/CSRF checks)
replaces the old shared nginx basic auth for `/ui/` and `/ui/daemon/`. `/ui/office/` is
public for scoped Collabora iframes; `/ui/wopi/` is admin-session-gated through nginx
`auth_request` to `/api/auth/admin` (no browser Basic-auth prompt).

Native clients have no cookie jar, so the same session token is also accepted as
`X-RLS-Token: <token>` (or `Authorization: Bearer <token>` on a direct connection), and a
login that sends `X-RLS-Client: native` receives the token in the response body instead of
relying on the cookie. A browser never sends that header, so the HttpOnly cookie stays the
browser's only proof. A
header credential skips the CSRF double-submit because a browser cannot attach it
cross-site; the cookie keeps the check. A surface that cannot send headers at all (the
phone's WebView terminal) mints a single-use, 45-second `POST /api/auth/ws-ticket` and
puts `?ticket=` on the `/ws/` URL; only a websocket upgrade may redeem it, once. The
Basic credential nginx injects on the `/ui/daemon/` seam is never read as a session.

Creating a user fans out one identity to every service the cockpit uses. The account row
is the cockpit account; the daemon then provisions the OS/SSH account (vmfarm), the forge
account with the same username and password, and records on-demand services (sandbox
OpenCode, scoped WOPI token, VM clone). `user_services` stores per-service status
(`ready`, `on-demand`, `degraded`, `disabled`), the permission flag and the sealed
credential; a failing service is marked `degraded` and retried from the admin console
instead of rolling the account back. ADR: [`docs/adr/0030-unified-identity-and-service-provisioning.md`](docs/adr/0030-unified-identity-and-service-provisioning.md).

```json
"auth": {
  "mode": "local",
  "serviceKeyPath": "/etc/rls-ui/service.key",
  "gitea": { "apiUrl": "http://10.66.0.3:10009", "tokenFile": "/etc/rls-ui/gitea.token", "teamIds": [7] }
}
```

Per-service flags gate request paths (`/opencode`, `/api/office`, `/api/vm`, `/ws/pty`,
`/api/files` and `/api/repos`); `none`/`off` answers
`403 {"code":"service_disabled"}`. An admin always passes: the owner cannot lock
themselves out of a surface, so a flag set to `none` is ignored for that role.

Create the first admin once on the host, then start the daemon:

```sh
go build -trimpath -o /opt/rls-ui/rls-daemon ./server
/opt/rls-ui/rls-daemon -config /etc/rls-ui/daemon.json \
  -bootstrap-admin -admin-username <name>
# prints a one-time password; the first login forces a change
```

Each user is a real Unix account on vmfarm with a Home at
`/srv/rls-ui/users/<slug>/home`, key-only SSH, `bin/home`, the shared skill catalog and
the full numbered spine. The admin panel creates the account, returns a one-time app
password and a per-user SSH private key exactly once, and provisions the host over SSH.
The Home is mounted into Docker Sandboxes (`sbx`) and full VMs, so terminal and agent work
inside the active target. The VM menu supports **Docker (`sbx`)**, **VM (vmfarm libvirt)**
and **VNC**; regular users do not see the admin-only Desktop/Gitea/Local AI surfaces until
their per-user paths exist.

- Full VM base: `rls-vm-base.qcow2` on vmfarm, cloned by `/usr/local/bin/rls-vm` with a
  per-user NFS Home export, VNC on the vmfarm WG address and a `clean` snapshot.
- Per-user Office uses `rlsu` scoped WOPI tokens; users can open and create documents in
  their Home.
- Per-user OpenCode Chat runs `opencode serve` inside the active `sbx` sandbox.

Gated browser check: `npm run smoke:auth` starts an isolated auth daemon, logs in through
the real UI, performs the forced password change and asserts the admin cockpit. The
offline `npm run check` stays at 88 checks; the auth smoke adds 5.

ADR: [`docs/adr/0021-multi-user-local-auth.md`](docs/adr/0021-multi-user-local-auth.md).

### Live cockpit shell

With no daemon, or a daemon without the `pty` capability, the cockpit terminal is the original simulated parser and makes no network request. When the daemon is enabled it advertises `pty` unconditionally and the terminal mounts a self-hosted xterm connected to `WS /ws/pty`: a real interactive bash started in the active repo root, with the cwd badge following shell `cd` through OSC 7. Bare cockpit verbs are intercepted before they reach bash; commands with arguments such as `ls -la` or `help gcc`, and any pipe, redirection or other shell operator, pass the whole line through to the real shell, so ordinary commands, ANSI programs and pipelines work unchanged. Repo switches `cd` the shell into the new root. The shared shell survives workspace switches: an unmounted terminal detaches its subscriptions without closing the provider socket.

`npm run smoke:pty` is the reproducible gated check: it builds the daemon, starts it with `config/daemon.smoke.json`, waits for the `pty` capability, and runs `npm run smoke -- --daemon --pty`. Alongside the daemon checks it adds six — the live xterm replacing the simulated input, a real command echoing over the WebSocket, a cwd inside the configured repo, a cockpit verb followed by a real command typed into the mounted xterm, a workspace round-trip leaving exactly one live terminal attached, and the remounted terminal still running real commands (87 total). No credentials or model are required. ADR: [`docs/adr/0016-real-terminal-pty.md`](docs/adr/0016-real-terminal-pty.md).

### Live telemetry strip

With no daemon, a disabled/empty daemon URL or a daemon without the `telemetry` capability, the 38 px strip is unchanged: four simulated nodes with their original decorative bars and the same shallow popover. With the capability present, `WS /ws/telemetry` pushes real `ClusterSample[]` snapshots; the daemon polls config-driven node agents, or samples its own `/proc` only for a node explicitly marked `"local": true`. The strip keeps eight spark slots filled from a bounded 24-sample history, and the popover adds per-core bars, a process list, a thermal-throttle badge and a stale badge. A socket drop marks pills offline immediately and reconnects with backoff up to 15 s; a peer that stops sending without closing goes stale after four seconds. Agent detail arrays are capped, core bars keep their index order, agents are polled concurrently, and the throttle point is configurable per node. A node with neither `"local": true` nor an `agentUrl` is rejected at startup, so a missing remote agent cannot silently display the daemon host's `/proc`. No chart library or CDN is involved. ADR: [`docs/adr/0017-live-telemetry-feed.md`](docs/adr/0017-live-telemetry-feed.md).

`npm run smoke:daemon` covers the live feed: it connects, keeps the four node ids, matches pill CPU text to samples, fills spark slots from history, shows popover detail, and verifies a simulated drop turns pills stale before the provider reconnects and clears the flag. No node agents or credentials are required.

### File-backed Studio

With no daemon, a disabled/empty daemon URL or a daemon without the `files` capability, Studio is unchanged: the original sample document, canned diff and theme-mutation demo widget, with no network request. When the capability is present, focusing a text file in the explorer binds Studio to it through the daemon: `GET /api/files/:repo/*path` loads the real content and `POST /api/files/:repo/*path` saves debounced edits with an optimistic version hash. Paths are repo-relative; the daemon rejects traversal, symlink escapes, non-text extensions and files over 2 MiB, and writes atomically with a 409 conflict response when the disk version changed under the editor. A dirty editor is never clobbered: an external change raises a local-edit conflict banner with **Reload from disk** / **Keep local**. Clean changes hot-reload source and preview while preserving scroll. Agent `file:edited` events open a content-derived before/after diff banner whose **Accept Patch** and **Revert** write the actual file; either action is refused while the editor holds an unsaved change, so neither can overwrite local work. HTML files render in a sandboxed opaque-origin iframe that reloads on change; Office documents stay with the Collabora/WOPI bridge. The custom Markdown renderer remains the offline fallback (no renderer library or CDN). ADR: [`docs/adr/0018-file-backed-studio.md`](docs/adr/0018-file-backed-studio.md).

`npm run smoke:daemon` covers the live track: it opens `docs/index.md` from the fixture, hot-reloads external changes without losing scroll, guards a local unsaved edit against a conflicting disk write, derives an agent diff, writes it on Accept, restores it on Revert, refuses both while a local edit is unsaved, saves a debounced local edit and renders an HTML file in a sandboxed iframe that reloads on change.

### Live OpenCode pane

With no daemon the right pane keeps its original canned replies. To use a real agent, start `opencode serve --port 4096 --hostname 127.0.0.1`, set `"opencode": { "baseUrl": "http://127.0.0.1:4096" }` in `config/daemon.json`, and enable the daemon as above. The browser talks only to the daemon's `/opencode/api/*` proxy, so no server address appears in `src/`; non-loopback upstreams are rejected. The daemon advertises the `opencode` capability only when that URL is configured, and a prompt then creates a session scoped to the active repo cwd, streams assistant text into the pane, offers approve/deny for permission requests, and emits `file:edited` for the Studio and office tracks. The verified endpoints are `POST /api/session`, `POST /api/session/:id/prompt`, `GET /api/event`, and `POST /api/session/:sid/permission/:rid/reply` (OpenCode v2.3.2); the older `/session/:id/message` and `message.part.updated` names in the brief are stale.

`npm run smoke:opencode` is the reproducible gated check: it builds the daemon, starts a recorded-SSE loopback stub plus a daemon using `config/daemon.opencode-smoke.json`, runs `npm run smoke -- --daemon --opencode`, and stops both processes. It adds seven checks for session re-scope, delta assembly, the final text part, isolation from other sessions, the file-edit event, the permission decision and the upstream cwd (79 total). No model or credentials are required. ADR: [`docs/adr/0014-opencode-live-agent.md`](docs/adr/0014-opencode-live-agent.md).

### OpenCode Desktop UI proxy

The OpenCode server also serves the Desktop/web UI. Set `opencode.baseUrl` and
`opencode.uiProxyAddr` in `config/daemon.json`, start `opencode serve` with
`OPENCODE_PASSWORD`, and run the daemon with the same `OPENCODE_PASSWORD`. The
daemon starts a second loopback listener at `uiProxyAddr` that serves the UI at
`/` and proxies its assets, API and SSE with Basic auth injected; `/health`
advertises `opencode-ui`. With `auth.mode=local` the listener is wrapped by the
cockpit session gate: an active admin session opens it and everyone else gets
`401`/`403` without a browser login dialog. The UI must be served at the origin
root, never under a
subpath, because it uses `location.origin` for its server URL and service worker.
Pairing links are one-time and expire in five minutes, so the proxy's injected
auth is the durable path. With `uiProxyAddr` empty the listener is not started and
the pane stays offline.

## First deploy

- **Live URL:** <http://127.0.0.1:4173/> — the committed `dist/` served by the dependency-free static server on this machine.
- **Verify it:** `RLS_SMOKE_URL=http://127.0.0.1:4173/ npm run smoke` (or `node scripts/smoke.mjs --url http://127.0.0.1:4173/`). The same 49 checks run locally and against a deployed URL; they include geometry checks at 1600x900 and a narrow-container pass at 900x600, and the deployed run also checks target origin, same-origin assets, no external scripts/stylesheets and graceful save-back failure. Pane widths are relative to the configured split and adapt to small embedded windows; the mode switcher is a keyboard-navigable tablist and Settings is a labelled dialog with Escape and click-outside close.
- **Recipe:** `npm run check` → `npm run build` → commit `dist/` → `npm run serve` → URL-targeted smoke. The host needs Node only; no build or install happens there.
- **Rollback:** switch the host to a prior commit's `dist/` and re-run the URL-targeted smoke.
- Durable shared URL is deferred: GitHub Pages cannot serve this private repo on a free personal account. The office stack runs on `agx64` with private-interface binds; visibility stays private.

## Redeploy loop

`npm run dev` → `npm run check` → `npm run build` → commit `dist/` → `npm run serve` → URL-targeted smoke. No CI or Pages workflow yet.

Try `graph 3d`, `studio`, `vm`, `cd opencode-core`, `focus main.go`, `help` in the cockpit terminal; click a cluster pill for details; select a graph node to inspect outgoing links and backlinks; use **Settings** to change the accent token, inject a CSS snippet, switch workspaces, export config or reset to repo defaults.

## ARM Collabora office bridge

The **vm** workspace keeps its id but hosts a Collabora CODE editor for the shared DOCX repository on `agx64`. Human collaborators edit live in the browser; OpenCode talks to the WOPI host over HTTP through `rls-doc` and refuses to write while Collabora holds a WOPI lock. The bridge adds no separate tool server or credential file. F10 (implemented 2026-11-25) adds per-seat Collabora identity, an attribution ledger, "show me" visual mode and a separate `desktop` workspace; Collabora itself stays in this instance and is never moved into a sandbox. The shipped `desktop` config uses the snapshot-revertible `rls-desktop-1` KVM guest on `vmfarm`, with a loopback VNC tunnel to raxxar and a `golden` snapshot. It is config-gated (`config/desktop.json` + `collaboration` in daemon config) and degrades offline when the tunnel or VM is absent. Decisions and rationale: [`docs/adr/0009-arm-collabora-office-bridge.md`](docs/adr/0009-arm-collabora-office-bridge.md), [`docs/adr/0019-collaborative-desktop-sandbox.md`](docs/adr/0019-collaborative-desktop-sandbox.md) and [`docs/adr/0025-vmfarm-kvm-desktop.md`](docs/adr/0025-vmfarm-kvm-desktop.md). Specification: [`docs/superpowers/specs/2026-11-25-f10-collaborative-desktop-sandbox-design.md`](docs/superpowers/specs/2026-11-25-f10-collaborative-desktop-sandbox-design.md).

### Deploy on agx64

`agx64` is aarch64 with Docker; `collabora/code:latest-arm64` is the official ARM image. Copy `deploy/office/` to a working directory on that host, then:

```bash
cd /path/to/office
cp .env.example .env
# edit .env: RLS_BIND_HOST=<private-LAN-ip>, RLS_SHARED_DOCS=<absolute-path>,
#            RLS_EDITOR_PUBLIC_URL=http://<private-LAN-ip>:9980,
#            RLS_WOPI_PUBLIC_URL=http://<private-LAN-ip>:8090
mkdir -p "$RLS_SHARED_DOCS"
python3 seed-docs.py "$RLS_SHARED_DOCS"   # creates welcome.docx if absent
docker compose up -d
docker compose ps                         # both services healthy
```

`RLS_BIND_HOST` pins both published ports to a private interface. **There is no auth layer on these ports** — bind to a LAN/private address only and keep the host firewall closed to everything else. Never use `0.0.0.0` on a machine with a public interface. `access_token=rls-local` is a fixed WOPI protocol parameter, not a credential.

| Endpoint | Purpose |
|---|---|
| `http://<private-LAN-ip>:9980` | Collabora CODE (discovery, capabilities, editor iframe) |
| `http://<private-LAN-ip>:8090` | WOPI host, `/hosting/discovery` CORS proxy, `/manifest.json` file index |

The cockpit and `rls-doc` pass the browser-reachable WOPI URL as `WOPISrc`; Collabora accepts it because `RLS_WOPI_PUBLIC_URL` is added to `aliasgroup1` (the internal `http://wopi:8090` stays as a second alias). These must match the cockpit's `wopiBaseUrl`, or Collabora silently shows a blank editor. The WOPI host forwards the public Host when proxying discovery so the returned editor URL is browser-reachable; no Collabora revision hash is stored in the repo. Collabora 26.04 publishes `editnew` rather than `edit` for docx discovery; the resolver accepts either.

### Fully offline loopback deployment

For a host-local, no-egress instance (the wayfinder `home#34` fixture), use `127.0.0.1` and ports that do not collide with any existing WOPI/daemon service. `deploy/office/.env.example` carries the working values: WOPI `8092`, Collabora `9982`, and `RLS_DOC_ROOTS='{"home":"/srv/vault"}'` with `RLS_DOC_VAULT_ROOT=/mnt/knowledge/home`. The vault root is mounted into the WOPI container at `/srv/vault`, so the manifest indexes real vault files with `repo:relative/path` ids; leave `RLS_DOC_ROOTS` empty for the legacy flat `RLS_SHARED_DOCS` mode. Ignored AFK snapshots are skipped and office document types sort ahead of notes in the manifest.

Both published ports bind only to loopback; Collabora discovery is fetched from the compose network and its `urlsrc` is rewritten to `http://127.0.0.1:9982`, so no external discovery service is contacted. `npm run smoke:collab` against those ports verifies the live editor, and `npm run smoke:office` verifies the F09 lock-refusal loop with a stub discovery responder. If a production daemon already owns `127.0.0.1:8787`, run the office smoke with `SMOKE_DAEMON_ADDR` on a free loopback port.

### Runtime configuration

Open **Settings → Office (Collabora)** and set Collabora URL, WOPI URL and default document, then reload. The same values live under the `office` key of the `rls-ui:config` localStorage override:

```json
{ "office": { "editorBaseUrl": "http://<private-LAN-ip>:9980", "wopiBaseUrl": "http://<private-LAN-ip>:8090", "manifestUrl": "http://<private-LAN-ip>:8090/manifest.json", "document": "welcome.docx" } }
```

`config/office.json` holds the empty checked-in defaults. Changing endpoints needs no rebuild — only a reload. The browser `office.wopiBaseUrl` governs the manifest, selector and editor iframe; assistant writes use the separate `office.wopiBaseUrl` under `daemon` in `config/daemon.json`, which Settings does not change. Keep both pointing at the same WOPI host.

### rls-doc (agent file-level edits)

The `rls-doc` skill wraps `tools/rls-doc/rls-doc`. Set `RLS_WOPI_URL` and `RLS_EDITOR_URL`, or pass `--wopi-url` / `--editor-url`:

```bash
tools/rls-doc/rls-doc list
tools/rls-doc/rls-doc read welcome.docx
tools/rls-doc/rls-doc read welcome.docx --format json
tools/rls-doc/rls-doc create report.docx --text 'First paragraph'
tools/rls-doc/rls-doc create report.docx --markdown brief.md
tools/rls-doc/rls-doc append report.docx --text 'Another paragraph'
tools/rls-doc/rls-doc editor-url report.docx
```

`create` and `append` call `GET_LOCK` first. If a human has the document open in Collabora, the command exits with code `3` and `document is open in Collabora; ask the operator to close it` on stderr — distinct from generic failures so callers can surface a lock refusal. Do not add a force path.

### Assistant office loop

The OpenCode pane has two quick actions — **Draft report** and **Append section** — backed by a `OfficeClient` seam in `src/data/office-client.ts`. With no daemon, or a daemon that does not advertise `office`, the buttons fall back to the canned reply and make no network request at all. When `"office": { "wopiBaseUrl": "http://127.0.0.1:8090" }` is set in `config/daemon.json` and the daemon is enabled, the browser posts only to the daemon's `POST /api/office/create` and `POST /api/office/{name}/append`. The Go daemon validates the `.docx` name and text, then shells to the Python `rls-doc` bridge with a strict argv (no shell); WOPI lock checks and OOXML assembly stay in the one bridge that also serves the CLI. A held lock returns HTTP 409 with `locked: true` and the refusal is shown in the pane — there is no force path. A successful write refreshes the manifest, document selector, editor iframe, explorer tree and graph. Endpoints are config-driven; no office address is hardcoded in `src/`.

`npm run smoke:office` is the gated check: it builds the daemon, starts a loopback WOPI host plus a mock Collabora discovery responder, and runs `npm run smoke -- --daemon --collab --office`. Alongside the base and collaboration checks it adds seven for the capability, create→manifest→editor→explorer/graph, a successful append, and a held-lock refusal that writes nothing (95 total). No live Collabora container or model is required. ADR: [`docs/adr/0015-office-assistant-loop.md`](docs/adr/0015-office-assistant-loop.md).

### End-to-end verification

```bash
RLS_SMOKE_URL=http://127.0.0.1:4173/ \
RLS_OFFICE_BASE_URL=http://<private-LAN-ip>:9980 \
RLS_WOPI_BASE_URL=http://<private-LAN-ip>:8090 \
npm run smoke:collab
```

The gated run adds 17 checks (66 total): endpoint health, direct WOPI PutFile/GetFile with a literal OOXML marker, runtime config via `rls-ui:config`, the editor iframe and its `WOPISrc`, the office repo and graph, and the Settings inputs. `npm run check` stays offline and green without the office host. Live human sync across two browsers is verified manually before release and is not asserted by the headless harness.

## Documentation

- [`docs/spec.md`](docs/spec.md) — behaviour and wiring roadmap.
- [`docs/adr/`](docs/adr/README.md) — architecture decision records, including ADR 0009 for the ARM Collabora bridge.
- [`GLOSSARY.md`](GLOSSARY.md) — domain vocabulary.
- [`AGENTS.md`](AGENTS.md) — invariants for future agents.
- Deployment notes: [`deploy/host/README.md`](deploy/host/README.md), [`deploy/user-home/README.md`](deploy/user-home/README.md), [`deploy/vmfarm/README.md`](deploy/vmfarm/README.md).
- Tooling: [`tools/telemetry-agent/README.md`](tools/telemetry-agent/README.md), [`tools/tokenizer/README.md`](tools/tokenizer/README.md), [`docs/parity/mobile-desktop.md`](docs/parity/mobile-desktop.md).
- Implementation plans: [`docs/superpowers/plans/2026-11-22-arm-collabora-office.md`](docs/superpowers/plans/2026-11-22-arm-collabora-office.md), [`docs/superpowers/plans/2026-11-22-cockpit-layout-menu.md`](docs/superpowers/plans/2026-11-22-cockpit-layout-menu.md), [`docs/superpowers/plans/2026-11-28-gitea-forge-workspace.md`](docs/superpowers/plans/2026-11-28-gitea-forge-workspace.md), [`docs/superpowers/plans/2026-11-28-responsive-workspace.md`](docs/superpowers/plans/2026-11-28-responsive-workspace.md), [`docs/superpowers/specs/2026-11-22-cockpit-layout-menu-design.md`](docs/superpowers/specs/2026-11-22-cockpit-layout-menu-design.md).
