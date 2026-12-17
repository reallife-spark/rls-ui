# ADR 0021: OpenCode Desktop window in the OpenCode pane

- Status: Accepted
- Date: 2026-11-30
- Implements: wayfinder map `reallife-spark/home#44`, ticket `reallife-spark/home#46`
- Research: `reallife-spark/home#45`, `docs/research/2026-11-30-opencode-web-ui-embedding.md`
- Invariants: ADR 0004 (OpenCode is a shared view), ADR 0005 (shared leaf stays mounted), ADR 0010 (optional loopback daemon), ADR 0014 (live OpenCode pane through a loopback proxy), config truth (no hardcoded server address)

## Context

The right-hand pane is a bespoke chat surface with voice, office quick-actions, context sync, permission controls and `file:edited` events. The owner wants the OpenCode Desktop experience — the server's web UI, which is the same UI as the native Desktop app — as the OpenCode window, with the terminal hidden by default. The native Desktop app cannot be iframed; the server web UI can.

Research on OpenCode v2.3.2 found:

- The UI is served at the origin root and assumes `currentServerUrl = location.origin`. Its routes and Workbox service worker also assume the root.
- The document has no `X-Frame-Options` and no `frame-ancestors`, so it is embeddable.
- The API requires Basic auth (`opencode` + server password); bearer tokens are rejected. The UI's connect screen expects a pairing link or password.
- Assets are absolute (`/_assets/...`), and a subpath mount would break the server URL, routing and service-worker scope.

## Decision

- The pane becomes a two-tab surface: **Chat** and **Desktop**, with Desktop as the default tab. Chat is always available.
- Desktop is served from a **dedicated loopback proxy origin** (for example `127.0.0.1:8788`), not a subpath of the rls-ui origin. The proxy serves the UI at `/`, proxies `/_assets/*`, `/icons/*`, `/site.webmanifest`, `/sw.js` and `/api/*` to the configured upstream, and injects the upstream Basic auth header from daemon config. No HTML rewriting.
- The proxy is a new loopback-only daemon seam with an `opencode-ui` capability. If the capability or upstream is absent, the Desktop tab is disabled and the pane stays on Chat. No address is hardcoded in `src/`.
- Desktop is a **global** OpenCode window: all projects and sessions. Chat remains the repo-scoped, voice/office-aware surface. The pane header shows the active repo.
- The custom chat's voice, office quick-actions, context sync, permission UI and `file:edited` behaviour stay in the Chat tab. A pane-header mic control targets Chat. A pending-permission badge on the Chat tab keeps approvals visible while Desktop is active.
- If the proxy, upstream or auth fails, the pane automatically falls back to Chat with a banner offering Retry and Settings. It never shows a blank or stale iframe.
- The iframe is focus-isolated: a click-to-interact overlay until focused, and parent Esc/shortcuts are suppressed while the iframe has focus.
- Chat and Desktop keep **separate sessions** and are labelled as such. Do not mirror or imply a shared session until the web UI exposes a reliable active-session route.
- The iframe opens on a session view, never a terminal. The exact terminal toggle, default and persistence are decided in `reallife-spark/home#50`; this ADR only forbids auto-mounting a terminal in the pane.

## Consequences

- A new daemon listener/config and capability are required; the existing custom pane and its offline fallback are unchanged.
- The connect-screen bootstrap remains the main UX risk. The target is proxy-injected Basic auth plus a pre-seeded server entry; the fallback is a one-time "Use password" entry inside the iframe. Pairing links are not a foundation (one-time, five-minute expiry).
- OpenCode upgrades can change asset hashes, CSP and auth behaviour. Pin v2.3.2 for the first implementation and re-run the embedding probe on upgrade.
- The embedded UI's service worker is scoped to the dedicated origin, so it cannot claim the rls-ui root.
- Tests can assert the tab switch, capability gating, fallback banner and focus isolation at the existing smoke seam. They cannot prove a real password bootstrap or the native Desktop app; those stay manual or become a focused prototype.
