# ADR 0022: Star-map graph mode, palette and settings

- Status: Accepted
- Date: 2026-11-30
- Implements: wayfinder map `reallife-spark/home#44`, ticket `reallife-spark/home#48`
- Research: `reallife-spark/home#47`, `docs/research/2026-11-30-starmap-port.md`
- Amends: `docs/adr/0021`-era graph styler decision (`reallife-spark/rls-ui#21`) on palette presets
- Invariants: ADR 0012 (real graph edges), ADR 0013 (interactive 3D orbit), config truth, `rls-ui:config` overrides

## Context

The owner wants the wayfinder-maps star-map look and settings in the rls-ui graph. The reference is a 2.5D canvas renderer built for 10–30 wayfinder tickets: parallax starfield, status-coloured glowing stars, curved edges with flow particles, deterministic rank-biased layout, labels, fog, HUD and a ticket panel. The rls-ui graph is a file graph with up to 300 nodes, live physics, 2D/3D orbit, drag, isolate and a file inspector.

The reference's status colours encode ticket state; the repo graph's colours encode file category. A literal copy would imply meaning the repo graph does not have. The port must keep the look while preserving the graph's own semantics and interactions.

## Decision

- **Mode:** `starmap` becomes the default 2D renderer. The existing 2D mode is renamed `Starmap`; 3D stays unchanged and separate. No third mode.
- **Palette:** default to a named `wayfinder` preset with the exact core/glow colours from the reference. A `token` preset uses the `gh-*` tokens. Config stores the preset name plus optional per-token overrides. This amends the earlier "token names only" rule to allow named presets; overrides remain token names.
- **Nodes:** file category determines the star colour. Degree/importance scales the radius within a bounded range. Selection uses the white ring/flare; focus/neighbours use a brighter glow. Do not invent frontier/claimed/blocked states for files.
- **Edges:** curved quadratic edges with midpoint arrowheads. Flow particles run **only on edges leaving the selected node**; other edges stay static. This reads direction without a false "satisfied" concept.
- **Layout:** deterministic rank-biased starmap layout, rank = longest-path depth from directed edges. Freeze after it settles; node drag moves individual stars. The existing live physics remains available as a setting. 3D keeps its own camera and layout.
- **Motion:** twinkle, glow pulse, idle bob and selected-edge flow are on by default. `prefers-reduced-motion` disables them; the styler exposes motion toggles.
- **Labels:** file labels with the reference's greedy declutter, capped (initially 80) and hidden when zoomed out (below the reference's 0.22 threshold). The inspector remains the text alternative.
- **Settings:** one `graph.starmap` block in config JSON, with `rls-ui:config` overrides and optional per-repo overrides. Extend the existing graph styler (`rls-ui#21`); no separate starmap panel.
- **Not ported:** fog nebulae, HUD counts/progress, splash/map-list screens, the ticket detail panel and the wayfinder polling/reload model. The graph keeps its inspector and the telemetry strip.
- **Performance:** pre-render glow/core sprites; cap labels and particles; degrade in the order labels → flow particles → glow quality → starfield density if the frame budget is missed. Keep the current 2D renderer as the fallback.

## Consequences

- `rls-ui#21` is amended rather than superseded: the styler gains a `starmap` block and a palette preset selector.
- New config keys and per-repo overrides must be added to the config schema and the offline mock path.
- The star treatment is visual, not a new data model: no status field is added to graph nodes.
- The deterministic layout gives spatial memory but freezes positions; the physics setting is the escape hatch for users who prefer the old motion.
- 300-node performance is a real risk; the sprite cache and effect budget are part of the implementation, not follow-up polish.
- Tests can cover rank/layout math, palette mapping, mode switch, selection/drag/zoom, label caps and fallback. The visual feel still needs a prototype and a human look.
- Accessibility: reduced motion and the inspector text alternative are required; canvas-only labels are not the only route to a file.
