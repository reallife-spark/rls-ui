# F10 — Collaborative desktop sandbox: live Collabora identity, AI GUI control and human takeover

- Date: 2026-11-25
- Status: **Accepted specification — ready to implement. The F10 hold is lifted.**
- Supersedes: `2026-11-23-f10-vm-display-design.md` (that file is retained as historical context only)
- Source: the original Gemini conversation (`docs/conversation.md`), the 2026-11-25 design
  grilling recorded in Home `02_Daily/2026-11-25.md`, and the full Q1–Q23 grilling transcript in the
  2026-11-25 OpenCode session. The daily note is a summary, not the decision record.
- Ticket: `reallife-spark/rls-ui#13` (F10 VM display). The issue keeps its current label/state until
  implementation lands; this revision does not amend the issue body.
- Depends on: F01 (daemon seam), F02 (repo registry), F06 (OpenCode live agent), F09 (office
  assistant loop).
- Invariants: ADR 0003 (framework-free), ADR 0004/0005 as amended here (new view/workspace by
  registration, not shell switches), ADR 0009 (ARM Collabora/WOPI bridge, lock discipline, private
  bind, no credential) except for the single-identity posture explicitly superseded by ADR 0019,
  config truth and no hardcoded address in `src/`.

## Context

The earlier F10 spec described a watched `vmfarm` VM with an AI driving it through a VNC/MCP tool.
It was deferred while the office bridge became the collaborative document surface. That bridge works,
but its WOPI host currently issues one identity (`UserId: rls-operator`) and one fixed access token
(`rls-local`) to everyone, and the cockpit's Collabora instance was deliberately kept separate from
any desktop. The user has now lifted the hold with a sharper requirement:

- humans and their AI assistants must co-edit the **same live Collabora document** and see each
  other's edits as they happen;
- each participant, human or AI, must also be able to use a **Desktop sandbox** — a graphical
  container they can share with an AI companion;
- API work is the fast default for both humans and AIs; the literal phrase **"show me"** switches
  the assistant to visual GUI work using the `computer-user` skill;
- every creation or edit must be attributable to the human or AI that caused it.

This is two surfaces, not one: Collabora stays a standalone service in its own iframe, and the
Desktop sandbox is a separate container desktop. Neither is embedded in the other.

## Decision reconciliation

Later grilling rounds settled points that earlier rounds had appeared to close. They are recorded
here so a fresh session does not relitigate them:

- **Q6 → Q11 (per-seat identity):** round 2 accepted a follow-up ticket for per-user WOPI identity;
  Q11 explicitly brought that slice into this build. Office is therefore not untouched: the WOPI
  host, editor URL builder and `rls-doc` bridge carry per-seat identity, and the office gate is
  extended.
- **Q5(a) vs the explicit placement rule:** the offered option allowed a Desktop sandbox to *open a
  Collabora window*. The user's own answer was stronger — Collabora always opens its standalone
  instance, never a Collabora inside a Desktop sandbox. The stricter rule wins: no sandbox hosts
  Collabora, and acceptance does not require opening Collabora inside a sandbox.
- **Q4 (many participants):** each participant gets their own sandbox over the shared documents;
  one driver is active at a time. The optional handoff/"take the wheel" request mode is not part of
  this build; simultaneous multi-pointer control remains out of scope.
- **Q13/Q18 (AI visual seat):** the AI's eyes and hands for Collabora are a daemon-managed headless
  browser seat pointed at the same standalone instance. API mode stays the default; "show me" is
  the only switch to visual mode.
- **Q15/Q16 (transport and lifecycle):** noVNC/RFB over the daemon's loopback websocket with
  self-hosted assets, an on-demand sandbox per seat, named snapshots in the shared directory, and no
  reaping while a seat is attached.
- **Q22 (gates):** the gated suites must prove the acceptance criteria, not merely that endpoints
  answer. HTTP-surface assertions alone cannot prove framebuffer, release, snapshot or detach.

## Locked vocabulary

| Term | Meaning |
|---|---|
| **Desktop sandbox** | An isolated graphical guest running as a local Docker container on `raxxar`, exposed through the `desktop` workspace. |
| **Guest** | The OS/container instance inside a Desktop sandbox. |
| **Seat** | One attached participant identity, human or AI, with a stable id and display name. |
| **Driver** | The party currently holding input on a seat. Human input suspends AI input; a release control returns it. |
| **API mode** | Work done through deterministic daemon/file/WOPI seams. Default for humans and AIs. |
| **Visual mode** | Work done through `computer-user`'s observe → aim → act → verify loop on a screen. Entered on "show me". |
| **Attribution ledger** | Append-only daemon-local record of creations and edits with actor, channel, target and hashes. |
| **UI sandbox** | The F08 Studio preview iframe. Not a Desktop sandbox. |

Full definitions live in `GLOSSARY.md`. "VM" is no longer the name of this feature; `vm` remains the
legacy id of the office workspace.

## Target behaviour

### 1. Live Collabora collaboration with distinct identities

- The `vm` workspace continues to embed the real Collabora CODE instance; no Collabora server is
  placed inside a Desktop sandbox and the office workspace is not renamed or reclaimed.
- When a human opens a document, the browser asks the daemon for a seat record and builds the editor
  URL with a **per-seat, per-document, non-secret WOPI access token**. Token shape:
  `rls.<alphanumeric-seat-id>.<sha256(document-id)[:8]>.<base64url(display-name)>`. It is a protocol
  parameter, not a credential; the private bind remains the security boundary.
- The Python WOPI host validates the shape and derives `UserId`, `UserFriendlyName` and `OwnerId`
  from it. `UserId` is alphanumeric and stable per seat; `UserFriendlyName` is the author label shown
  by Collabora. `IsAnonymousUser: true` is honest because there is still no login system.
- Human display name comes from the daemon host's local account (`os/user.Current()`), with an
  optional config override map for named seats. No name prompt and no new auth layer.
- An AI API write keeps the existing `rls-doc` path: strict argv, WOPI lock check, no force path. It
  now carries a seat identity and appends a ledger entry after success. An AI visual write uses its
  own AI seat in a daemon-managed headless Chromium window pointed at the same Collabora instance,
  so Collabora shows it as a live participant.

### 2. "Show me" visual mode

- API mode is the default for both humans and AIs. The OpenCode pane recognises the literal user
  phrase **"show me"** as a request to switch the assistant to visual mode on the active target —
  the open document or the attached Desktop sandbox.
- Visual mode uses the `computer-user` skill from the Home skill library. Its observe → aim → act →
  verify loop is adapted to a screen channel: a screenshot/CDP frame for the headless Collabora seat,
  or the noVNC framebuffer for a Desktop sandbox.
- `computer-user` hard stops are preserved: no blind clicking, no destructive action without
  confirmation, and stop after two failed attempts on the same target.
- Human input always wins. On a Desktop sandbox the browser sends human pointer/key events over
  `WS /ws/desktop/{id}`; AI events go through `POST /api/desktop/{id}/input`. The daemon serialises
  both into one input stream and suspends AI input while a human is driving. The view shows a clear
  **AI driving / you driving** indicator and a release control.

### 3. Desktop sandbox runtime

- Sandboxes run as local Docker containers on **`raxxar`**, the machine that hosts the daemon and
  browser. Docker and Xvfb are already installed there; the container image owns its X server and VNC
  server. Podman and remote VM hosts are not required for the initial build.
- `config/desktop.json` declares the image, runtime, seat pool, VNC port range, shared repo bind
  path and snapshot directory. No host, port or image is hardcoded in `src/`.
- A seat gets a sandbox on demand and keeps it while attached. The shared repository/documents are
  bind-mounted read-write so both the guest and the cockpit see the same files; existing file-level
  locking conventions still apply to office documents.
- Sandboxes are ephemeral by default. A named snapshot is written to the configured shared directory;
  there is no automatic reaping while a seat is attached. Snapshot/browser UI can be minimal in the
  first slice.
- A full OS VM on a configured `vmfarm`-class host remains an optional later deployment behind the
  same config seam. It is not needed for acceptance.

### 4. Framebuffer transport

- Initial transport is **noVNC/RFB over a loopback websocket**, served from self-hosted assets. The
  daemon owns the websocket bridge to the container's VNC port and the browser connects only to the
  daemon base URL. No CDN or external script is introduced.
- The `vm-display` view renders a full-height canvas inside the new `desktop` workspace and shows a
  labelled "no desktop connected" placeholder when the capability is absent. WebRTC/Selkies can be
  added later behind the same provider seam; it is not part of this specification.

### 5. Attribution ledger

- The daemon appends one JSON line per action to a configured, daemon-local file (0600 in a 0700
  directory), never to browser storage. `GET /api/activity` returns a bounded, newest-first view.
- Each record carries: timestamp, event id, `actor` (`kind`: `human`|`ai`, `id`, `displayName`,
  optional `session`), `channel` (`api`|`visual`|`wopi`), `target` (`kind`: `document`|`sandbox`,
  `id`), `action`, and `beforeHash`/`afterHash`. Hashes are SHA-256 of document bytes for document
  writes, or of the screenshot frame for visual actions; unavailable sides are `null`.
- The OpenCode pane gains a read-only activity subsection listing actor, action, target and time.
  Collabora's own change tracking remains authoritative for character-level authorship; this ledger
  is the cockpit-level record of who caused the action.
- Events are also emitted on the existing event bus (`events.emit/on` in `src/state.ts`) so views can
  refresh without polling.

## Contract / interface

### Workspace and views

- Add a fourth named workspace `desktop` in `config/workspaces.json` with a mode button in the shell
  header. The center is a full-height `vm-display` view; file explorer and OpenCode stay shared.
- Register `vm-display` in `src/views/registry.ts` as a `ViewDefinition`. Do not add a switch to
  `shell.ts`. `vm` stays as the office workspace.

### Daemon capabilities

`server/health.go` currently returns `files`, `graph`, `pty` and conditionally adds `opencode`,
`office`, `telemetry` in `server/main.go`. Add:

- `collaboration` when office URLs and collaboration identity config are valid;
- `desktop` when desktop config is valid. Per-sandbox availability is reported in the list endpoint,
  not by withholding the capability.

### Endpoints and events

- `GET /api/collaboration/seats` — active seats with id, kind, display name, target and per-seat WOPI
  token.
- `GET /api/activity` — bounded newest-first ledger view.
- `GET /api/desktop/sandboxes` — configured sandboxes, state and attached seat.
- `POST /api/desktop/{id}/input` — AI input event, queued behind human input.
- `WS /ws/desktop/{id}` — framebuffer, human input, connection and input-mode events. Loopback origins
  only, matching F01's policy.
- Events: `collab:activity`, `collab:seats`, `desktop:connected`, `desktop:disconnected`,
  `desktop:frame`, `desktop:input-mode`.

### Config

- `config/collaboration.json`: seat overrides, AI label, activity log path and retention bound.
- `config/desktop.json`: runtime/image, seat pool, VNC port range, shared repo bind path, snapshot
  directory and optional external host pointer.
- Both merge through the existing `rls-ui:config` override pattern. Disabled or empty config makes no
  network call, opens no socket and leaves the browser on mock/placeholder data.

## Acceptance criteria

1. Two browser seats open the same DOCX in Collabora and see distinct live authors/cursors; an AI API
   write and an AI "show me" visual edit both appear as attributable changes in the document.
2. A human attaches to a Docker Desktop sandbox through noVNC and sees the live framebuffer; the AI
   companion can drive the same sandbox through `computer-user`, and human input immediately suspends
   AI input with a correct driving indicator and working release.
3. Every create/edit in scope produces a ledger record with actor kind/id, channel, target, timestamp
   and hashes; the read-only activity pane shows it.
4. The `vm` workspace and its office smoke checks still work; Collabora is never embedded in a
   Desktop sandbox.
5. With no daemon, no Docker and no office host, `npm run check` stays green at 49 offline smoke
   checks; the desktop view shows a clean disconnected placeholder and opens no socket.
6. All addresses, images, ports and paths come from config; no server address is hardcoded in `src/`.
7. Sandbox attach/detach and named snapshots work against the shared repo on `raxxar`; a sandbox is
   not reaped while attached.

## Verification

- `npm run check` — 135 unit tests, `tsc --noEmit`, Vite build, 49 offline smoke checks unchanged.
- `npm run smoke:office` — extended with stubbed per-seat WOPI identity, distinct authors and ledger
  assertions; still needs no live Collabora container.
- `npm run smoke:desktop` — gated local-Docker check: container starts, noVNC canvas mounts, human and
  AI input are serialised, takeover indicator flips, snapshot/detach works. If Docker is unavailable
  the gate reports a clear skip reason; it never weakens the offline gate.
- Go test/vet/static build/gofmt, Python office and `rls-doc` suites, `git diff --check`.
- Manual release gates: two-browser live Collabora sync with distinct authors, and a human takeover
  that visibly interrupts an AI driver on a live sandbox.

## Implementation slices

1. **Identity and ledger** — per-seat token/identity in `src/data/office.ts` and `deploy/office/`,
   daemon seat/activity endpoints, activity pane, Python WOPI tests.
2. **Desktop seam** — `desktop` workspace, `vm-display` view, noVNC provider, Docker lifecycle,
   capability and smoke placeholder.
3. **Visual mode** — load `computer-user` into the Home default skill set, wire its screen/input
   adapter to both the headless Collabora seat and the sandbox framebuffer, add arbitration and status.
4. **Closeout** — gated smokes, review, README/ADR/Home records and final gate run.

## Out of scope / non-goals

- No WebRTC/Selkies transport in the first build; no MCP tool or VNC/MCP wording resurrected.
- No simultaneous multi-pointer control of one framebuffer; input is arbitrated, not merged.
- No SSO, credential file or auth layer beyond the existing private-bind posture.
- No Collabora server inside a Desktop sandbox; no move or rename of the `vm` workspace.
- No hash-chained or signed ledger, no snapshot browser UI beyond the minimum needed to name and
  restore a snapshot.

## Builder notes

The old F10 spec's noVNC-vs-WebRTC choice is resolved as noVNC first. Its VNC/MCP tool is replaced by
the daemon-owned input path plus `computer-user`. Its "graceful absence" and offline-gate requirements
are unchanged. Do not commit unless explicitly requested.
