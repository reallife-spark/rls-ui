# F10 — VM display: noVNC/WebRTC desktop + AI GUI control + human takeover (DEFERRED)

- Date: 2026-11-23
- Status: **superseded on 2026-11-25 — historical context only. Do not implement from this file.**
- Superseded by: [`2026-11-25-f10-collaborative-desktop-sandbox-design.md`](2026-11-25-f10-collaborative-desktop-sandbox-design.md) and ADR 0019. The hold is lifted; Collabora identity, local Docker Desktop sandboxes, noVNC, `computer-user` visual mode and the attribution ledger are the accepted design.
- Source: Gemini conversation turn 2 ("Live Virtual Machine Display", lines 624–634 and 695–703)
  and wiring roadmap item 5 ("embed a live noVNC HTML5 canvas pointed at the `vmfarm` WebSocket
  proxy").
- Depends on: F01 (daemon seam); realistically also F06 (live OpenCode) for the AI-control loop.
- Ticket: "F10: VM display (deferred)" — file with a `deferred`/`hold` label; do not schedule.
- Invariants: ADR 0004 (register a view, don't add a shell switch), ADR 0005 (named workspaces),
  ADR 0009 (office keeps the `vm` workspace; private-bind posture), config truth.

## Hold directive

The user explicitly chose to **keep the Collabora office panel as the collaborative work surface**
and to **defer the virtual-desktop display** until more of the other tracks land. This spec exists
so the feature is fully specified and ticketed, but **no implementation work should start** until
the user lifts the hold. It must not block F01–F09.

## Intent / why

The conversation's third center mode was an interactive virtual-machine desktop: the operator
watches a real KVM/QEMU (or container) desktop for `vmfarm` while the AI drives visible GUI
sequences, and the operator can take over mouse/keyboard at any moment. Use cases named in the
conversation: desktop apps, GUI testing, headless-browser automation, full OS workflows.

This is distinct from the office surface (F09): office is document collaboration; the VM display is
a full remote desktop with AI input control. Both are "the AI works while the human watches and can
intervene," but on different substrates.

## Current state / why it was deferred

- The original prototype's VM mode was a **simulation**. When the repo went ARM-native, ADR 0008
  (GenOffice, x86_64-only) was superseded by ADR 0009 (Collabora CODE arm64), and the `vm`
  workspace was repurposed to host the **office editor** (`src/views/vm.ts` embeds the Collabora
  iframe). So today the `vm` workspace = office, not a desktop.
- `vmfarm` exists as a telemetry node (`src/data/telemetry.ts`, `CLUSTER_NODES`) — the KVM/QEMU
  host — but there is no desktop stream, no VNC proxy, and no AI input tooling in the repo.
- The host is aarch64 (`agx64`); any VM/desktop stack must be ARM-compatible or run on a reachable
  x86 host, the same constraint that drove ADR 0008→0009.

## Target behavior (when the hold is lifted)

1. **Desktop stream.** Expose the `vmfarm` KVM/QEMU (or container) desktop to the browser via one of:
   - **noVNC** — WebSockets over RFB, rendered in an HTML5 `<canvas>` (the conversation's primary
     suggestion; simplest, ARM-friendly). Requires a VNC server on the guest + `websockify` proxy.
   - **WebRTC** — Selkies/GStreamer for lower latency (heavier; optional alternative).
   The daemon (F01) provides/points at the WebSocket proxy; the endpoint is config-driven, never a
   hardcoded host.
2. **AI GUI control.** Give the assistant a VNC/MCP input tool (conversation names `vnc_mcp` or
   QuickDesk MCP) so it can send mouse/keyboard actions to the guest. The operator watches the
   framebuffer update live as the AI acts. This routes through the live OpenCode integration (F06).
3. **Human takeover.** The operator can grab input at any moment; human input takes priority and
   pauses/supersedes AI input. Provide a clear "AI driving / you driving" indicator and a release
   control. AI input must never fight the human for the pointer.
4. **Own surface, office intact.** The VM display gets its **own workspace** (proposed id `desktop`)
   and mode button, registered as a new view (e.g. `vm-display`) in `src/views/registry.ts`. The
   existing `vm` workspace **keeps hosting Collabora** (F09) — do not reclaim or rename it. The
   builder may alternatively present office + desktop as tabs in one workspace, but office must
   remain reachable and unchanged. Full-height center (100% height, 50% width) per the conversation.
5. **Graceful absence.** With no desktop/proxy reachable, the view shows a clear "no VM connected"
   state (and, offline, a labelled placeholder) — never a broken iframe or console errors. The
   offline `npm run check` gate must stay green without any VM host.

## Contract / interface

- New `ViewDefinition` `vm-display` (`src/views/vm-display.ts`), registered in the registry; a new
  workspace in `config/workspaces.json` and a mode button in the shell header.
- Config: desktop/proxy URL + guest id under a config section (e.g. `config/desktop.json`), merged
  via `rls-ui:config`, mirroring the office pattern. No hardcoded host/port in `src/`.
- Daemon (F01): a `desktop` capability; a WS proxy endpoint or a config pointer to an external
  `websockify`. AI input goes through a VNC/MCP tool exposed to OpenCode (F06), not a bespoke path.
- Events: `desktop:input-mode` (ai/human), `desktop:connected`/`desktop:disconnected`.

## Acceptance criteria (for the future implementation, not now)

1. With a reachable `vmfarm` desktop + proxy, the center shows a live, interactive desktop canvas.
2. The AI can drive visible GUI actions via the VNC/MCP tool; the framebuffer updates live.
3. The human can take over input instantly; AI input yields; the driving-mode indicator is correct.
4. The office (`vm`) workspace is unchanged and still passes the 16 collab checks.
5. With no VM host, the view shows a clean disconnected/placeholder state; all 38 offline smoke
   checks pass; `npm run check` stays green.
6. Endpoints are config-driven; ARM/aarch64 constraint is respected (or a reachable x86 host is used).

## Verification (future)

- A gated `--desktop` smoke mode (only when a VM host is configured) asserting the canvas mounts and
  input-mode toggles; never required by the offline gate.
- Manual release gate: human takeover actually interrupts AI input on a live guest.
- `npm run check`, `git diff --check`.

## Out of scope / non-goals

- Do not implement while the hold is active. Do not disturb the office bridge or the `vm` workspace.
- No change to telemetry node ids (`vmfarm` stays). No framework migration; noVNC is a canvas widget.
- Do not add a credential/auth layer beyond the private-bind posture (ADR 0009 precedent).

## Left to the builder (after the hold is lifted)

Choose noVNC vs WebRTC, the guest/proxy topology on ARM, the VNC/MCP tool, and the workspace
composition (separate `desktop` workspace vs office+desktop tabs). Keep office intact and the offline
gate green. Do not commit unless requested.
