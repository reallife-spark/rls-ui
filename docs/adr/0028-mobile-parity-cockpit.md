# ADR 0028 — Mobile-parity cockpit: five workspaces, OpenCode Desktop on the right

- Status: Accepted
- Date: 2026-12-09
- Supersedes: the three-workspace layout in ADR 0004/0005 where they conflict
- Related: ADR 0004 (OpenCode is a shared view), ADR 0021 (OpenCode Desktop window),
  ADR 0022 (starmap graph mode), ADR 0025 (vmfarm KVM desktop)

## Context

The mobile cockpit and `rls-ui` had drifted apart:

- the mobile app ships four center leaves — Studio, Terminal, VM (noVNC) and Desktop
  (Collabora) — while `rls-ui` shipped three plus F10, with the opposite naming
  (`vm` hosted Collabora, `vm-display` hosted noVNC);
- `rls-ui` had no Gitea workspace on `main`, only on an unmerged branch;
- the right pane defaulted to a bespoke chat, while the daemon already exposed the
  real OpenCode server UI through a loopback proxy;
- the graph silently truncated at the daemon's 300-node cap, with no cluster collapse
  and no physics guard.

The owner asked for functional parity by category, a full OpenCode window on the
right, Gitea named as Gitea, and a visibly richer desktop graph.

## Decision

1. **Layout is 18 / 50 / 32** — a small always-visible Files column, the five-mode
   center, and a 32% OpenCode column. Ratios live in `config/workspaces.json`.
2. **Five workspaces**: `cockpit`, `studio`, `vm` (labelled Office), `desktop`
   (noVNC sandbox) and `gitea` (labelled Gitea). The `vm` id is retained so existing
   overrides keep working; its label is Office, matching the mobile category.
3. **The right pane is the OpenCode server's own Desktop UI**, framed from the
   daemon's loopback UI proxy. The bespoke chat survives as the offline fallback tab
   because it owns voice, office and context-sync behaviour the server UI lacks. The
   pane re-wires on `daemon:ready`, since the shell mounts views before the probe.
4. **Graph degradation is explicit**: 3D collapses link communities above 200 nodes
   instead of dropping the tail (`clusterGraph`), and 2D physics is refused above 160
   nodes with a HUD note rather than a half-simulated cloud.
5. **Motion is part of the graph, not decoration**: eased fly-to and recenter, orbit
   momentum, selection ripple with neighbour cascade, comet-tail flow, edge draw-on,
   palette nebula, shooting star and depth-scaled stars. All of it is gated on
   `prefers-reduced-motion` and the existing missed-frame fallback.
6. **The deployed OpenCode UI needs its own origin.** The server UI assumes it owns
   the origin root (assets, router, service worker), so it cannot be mounted under
   `/ui/`. `opencode.uiUrl` lets the daemon advertise a public origin while the proxy
   itself stays loopback-only.

## Consequences

- `config/workspaces.json` is now five near-identical trees that differ only in the
  center leaf; a future simplification can hoist the shared shell, but parity first.
- Office and Desktop are still identified internally as `vm` and `vm-display`; the
  rename is deferred so saved overrides and tests keep working.
- Locally the Office pane needs the bridge on an address its Collabora container can
  fetch (`office.wopiServerBase`); the deployed origin uses origin-relative `./wopi`.
- The deployed OpenCode window requires a DNS name and certificate for its origin.
  Until that exists the pane reports the load failure and offers the Chat tab.
