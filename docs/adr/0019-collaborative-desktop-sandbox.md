# ADR 0019: Collaborative desktop sandbox and per-seat Collabora identity

- Status: Accepted; decision 4 superseded by ADR 0025 (vmfarm KVM desktop sandbox)
- Hosted multi-user mode is added by ADR 0021. The no-login WOPI seat identity in
  this ADR remains true for `auth.mode=none`; hosted mode uses local accounts.
- Date: 2026-11-25
- Implements: F10 / issue #13
- Supersedes: the deferred F10 posture in `docs/superpowers/specs/2026-11-23-f10-vm-display-design.md`;
  the single-identity and "no virtual desktop" parts of ADR 0009; the three-workspace count in ADR 0005
  and the six-view count in ADR 0004 **when F10 is implemented**.
- Preserves: ADR 0003 (framework-free plain DOM), ADR 0009's ARM Collabora/WOPI bridge, WOPI lock
  discipline, private-interface bind and no force path, ADR 0010/0014/0015 daemon and OpenCode seams,
  config truth and no hardcoded address in `src/`.
- Specification: `docs/superpowers/specs/2026-11-25-f10-collaborative-desktop-sandbox-design.md`.

## Context

F09 delivered a working but single-identity office bridge: the WOPI host returns
`UserId: rls-operator` and `UserFriendlyName: RLS Operator` for every browser, and
`src/data/office.ts` uses the fixed `rls-local` access token. Multiple humans therefore appear as one
author, and the assistant edits files through `rls-doc` without a live visual presence. The original
F10 proposal was a passively watched `vmfarm` VM driven by a VNC/MCP tool; it was deferred when the
office panel became the collaborative surface.

The user lifted the hold on 2026-11-25 with three clarifications: Collabora must remain its own live
co-authoring service rather than an app inside a desktop; each human and AI must be able to work in a
shared Desktop sandbox with a shared repo; and all creation/edit input must be attributable to the
human or AI that caused it. API work is the default; the phrase "show me" switches the assistant to
visual GUI work using the `computer-user` skill.

## Decision

1. **Two surfaces, one cockpit.** Keep the `vm` workspace and its Collabora iframe unchanged in id and
   role. Add a fourth workspace `desktop` and a seventh `ViewDefinition` `vm-display`, registered in
   `src/views/registry.ts`. Collabora is never moved into the Desktop sandbox. ADR 0005 and ADR 0004
   are amended only to add these entries; their registration and shell-chrome rules stand.

2. **Per-seat Collabora identity.** Replace the fixed WOPI token with a non-secret, URL-safe token
   scoped to one seat and one document:
   `rls.<alphanumeric-seat-id>.<sha256(document-id)[:8]>.<base64url(display-name)>`. The Python WOPI
   host validates the shape and derives `UserId`, `UserFriendlyName` and `OwnerId` from it. The human
   display name comes from the daemon host's local account with an optional config override; an AI
   seat gets a configured label plus its OpenCode session id. `IsAnonymousUser: true` records that
   there is still no login. No credential file, token secret or auth layer is added — the boundary
   remains the private bind.

3. **Two AI participation modes.** API mode keeps `rls-doc` as the deterministic, lock-guarded writer
   for create/append and adds a ledger entry after success. Visual mode is entered only on the explicit
   user phrase "show me"; it uses `computer-user`'s observe → aim → act → verify loop, with a
   daemon-managed headless Chromium seat for Collabora and the noVNC framebuffer for a Desktop
   sandbox. The skill's hard stops on blind clicking and destructive actions are retained. The user
   explicitly approved loading `computer-user` into Home's default skill set.

4. **Local Docker Desktop sandboxes.** `config/desktop.json` declares the image, runtime, seat pool,
   VNC port range, shared repo bind path and snapshot directory. Sandboxes run as containers on
   `raxxar`, the machine hosting the daemon and browser; the container owns its X and VNC servers.
   A seat gets a sandbox on demand, keeps it while attached, and can save named snapshots into the
   shared repo. Docker and Xvfb already exist there; Podman and remote VM hosts are not required. A
   full VM on a configured `vmfarm`-class host remains an optional later deployment.

5. **noVNC first, daemon-owned transport.** The browser connects only to the daemon base URL. The
   daemon bridges loopback websockets to the container VNC port and serves self-hosted noVNC assets;
   no CDN or external script is introduced. WebRTC/Selkies can later sit behind the same provider
   seam. Human pointer/key events arrive on `WS /ws/desktop/{id}`; AI input uses
   `POST /api/desktop/{id}/input`. The daemon serialises both streams, human input suspends AI input,
   and the view shows **AI driving / you driving** plus a release control.

6. **Attribution ledger.** A daemon-local append-only JSONL file (0600 in a 0700 directory) records
   each action with actor kind/id/display name/session, channel (`api`/`visual`/`wopi`), target,
   timestamp and before/after SHA-256 hashes. `GET /api/activity` serves a bounded read-only view to
   an activity subsection in the OpenCode pane. Collabora's own change tracking stays authoritative
   for character-level authorship; this ledger records who caused the cockpit action.

7. **Capability and gate contract.** `/health` gains `collaboration` and `desktop` capabilities when
   their config is valid. New config lives in `config/collaboration.json` and `config/desktop.json`
   with `rls-ui:config` overrides. Disabled or empty config makes no network call and opens no socket.
   The offline 49-check smoke stays unchanged; `npm run smoke:desktop` is gated on local Docker and
   `npm run smoke:office` is extended with stubbed per-seat identity and ledger assertions. No live
   Collabora container is needed for CI.

## Consequences

- Multiple humans and their assistants can be distinguished as authors inside Collabora, and each
  edit can be traced back through the cockpit ledger. The token is explicitly not authentication: a
  caller on the private network can still forge identity, which is accepted for this local posture.
- The WOPI host must stop treating `rls-local` as the only token. Its existing lock behaviour, OOXML
  assembly and `rls-doc` file-level write path stay in Python and continue to refuse writes while a
  human holds the document open.
- Visual mode adds a headless browser seat. That is heavier than API mode, so it is phrase-gated and
  respects `computer-user` hard stops; it does not replace `rls-doc` for bulk edits.
- Local Docker on `raxxar` makes desktop capacity machine-local and config-driven. Container escape
  and guest network exposure are bounded by the host firewall and the private-bind posture, not by a
  new auth layer. A remote VM host is a config change, not a redesign.
- Offline-first behaviour is preserved: no daemon or Docker means a labelled placeholder, no sockets
  and an unchanged `npm run check` gate.
- ADR 0009's two-browser manual sync check remains a release gate and is extended to assert distinct
  authors. A second manual gate proves that human input interrupts a live AI driver.
- `computer-user` becomes the 127th default Home skill. Its library text is unchanged; only the loaded
  symlink set and the documented count change.

## Alternatives considered

- **Keep one shared Collabora identity and rely on file-level writes only.** Rejected: the user wants
  live co-authoring with visible, attributable AI participation.
- **Run Collabora inside each Desktop sandbox.** Rejected: the user explicitly wants Collabora to open
  to its own instance.
- **VNC/MCP tool exposed directly to OpenCode, per the old F10 wording.** Rejected: it bypasses the
  daemon's single input stream, so human takeover and attribution cannot be enforced in one place.
- **WebRTC/Selkies first.** Deferred: heavier on aarch64; noVNC satisfies the same seam with less
  infrastructure.
- **Simultaneous multi-pointer input.** Rejected: arbitrated handoff is sufficient and far less error
  prone for both humans and agents.

## Verification

See the new F10 spec. Gate counts are not claimed until implementation; the design requirement is that
all existing gates remain green and the two new gated checks prove identity/ledger and
sandbox/takeover behaviour without a live Collabora or VM host.
