# ADR 0008: GenOffice office bridge for human + AI collaboration

This decision has been superseded by [ADR 0009: ARM-native Collabora office bridge](0009-arm-collabora-office-bridge.md).

- Status: Superseded by [0009](0009-arm-collabora-office-bridge.md)
- Date: 2026-11-22

## Context

The VM Display workspace was a simulation and the OpenCode pane was a mock. The product promise is that an operator and an AI can work on the same documents while both can see the GUI. GenOffice (`genspark-ai/genoffice`, Apache-2.0) supplies real Doc/Sheet/Slide/PDF engines, a CLI, an agent skill that supports OpenCode, and MCP tools. Its Linux builds are x86_64 only and its render/PDF paths need a display. This host is aarch64, so an x86_64 host is required.

## Decision

- Run GenOffice unmodified in an x86_64 container on the reachable x86 host. Install the `.deb` (not the AppImage, avoiding FUSE). Provide Xvfb, fluxbox, x11vnc and websockify/noVNC so the desktop is visible and controllable from a browser.
- Start GenOffice's networked MCP server (`genoffice mcp --http 3093 --host 0.0.0.0 --token …`) with `GENOFFICE_ALLOWED_ROOTS` bound to a shared workspace volume. Compose publishes the container ports only on `RLS_BIND_HOST`, a private host interface; the token comes from a host-side environment file with `0600` permissions. No credential is checked in.
- Attach the **real OpenCode CLI agent** through project config: a remote MCP server with `oauth: false`, a bearer header from `{file:~/.config/rls-ui/genoffice-token}` (mode `0600`, outside the repo), and the vendored GenOffice skill under `.opencode/skills/`. `{env:...}` substitution was unreliable with the long-lived local OpenCode service; file substitution is deterministic. The rls-ui OpenCode pane remains a simulated view in this pass.
- The VM Display leaf carries a configured `novncUrl` in workspace state; when present, the view embeds the noVNC desktop instead of the mock framebuffer, and the fake automation controls are hidden.
- A CORS-enabled manifest server exposes the shared workspace to the cockpit. The `office` repository lists those files and the graph rebuilds from them, so AI output is visible without a manual copy.
- Verify the whole path with one gated scenario in the existing smoke harness (`--collab`): MCP document creation → valid OOXML bytes on the shared volume → noVNC reachable → file visible in the explorer and graph.

## Consequences

- An operator can watch and take over the same desktop the agent works in; files are real Office formats.
- The networked MCP mode accepts `out` paths inside `GENOFFICE_ALLOWED_ROOTS`. Calling `create_docx` with `out: /workspace/<file>` writes the real OOXML file straight into the bind-mounted shared workspace, so the cockpit indexes it without a separate fetch/copy step.
- GenOffice's in-app HTTP server, whose tools drive a visible editor tab with live edits, is not the primary bridge here. Live typed edits remain a follow-up; the visible desktop is available for review and takeover.
- The token file must be installed on every machine that runs the real OpenCode CLI; it is never committed. The smoke harness still reads `GENOFFICE_MCP_TOKEN` from the invoking shell.
- ARM AGX nodes cannot run this image. The x86 host must be reachable for the end-to-end scenario; the normal `npm run check` stays offline and green without it.
- Cloud-only GenOffice tools (`search`, `image`, `media`) stay optional; everything else runs locally.
