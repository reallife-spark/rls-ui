# ADR 0007: One SplitContainer, dev-only save-back, frozen prototype

- Status: Accepted
- Date: 2026-11-22

## Context

The prototype had four independently implemented splitters with duplicated pointer logic. We also need a fast change/redeploy loop: edit layout or theme in the app, review the diff, rebuild, ship. Finally, the original single file is the provenance baseline and must remain inspectable.

## Decision

- Replace the four bespoke splitters with one config-driven `SplitContainer` (`src/split-container.ts`) and one pointer-capture implementation. Handles are absolutely positioned so they do not consume layout width and skew the 18/50/32 ratios; they still provide the drag shield, percentage HUD, limit clamping and double-click reset.
- Add a Vite dev middleware at `/__rls/config` for **Save to repo**, allow-listed to `config/workspaces.json`, `config/theme.json` and `config/snippets/*.css`. Static builds expose clipboard/download export only.
- Commit `dist/` (Vite `base: './'`) and serve it statically. The first deploy uses the dependency-free `scripts/serve-static.mjs` server (`npm run serve`) at `http://127.0.0.1:4173/`; no CI or Pages workflow yet. GitHub Pages is unavailable because the repository is private on a free personal account, and visibility must not change to work around it.
- The headless smoke harness accepts `--url` / `RLS_SMOKE_URL` so local and deployed builds run the same acceptance checks. Static-host checks assert same-origin assets, successful asset responses and graceful failure of the dev-only save-back endpoint.
- Preserve the original app as `docs/prototype/index.html`, excluded from the build; `scripts/extract-markup.py` regenerates view markup from it.
- Gate every change with `npm run check`, whose headless smoke test asserts layout, branding, view mounting, workspace switching and theme overrides.

## Consequences

- Splitter behaviour is defined once; a new split needs only a config node.
- Dev save-back makes tweaking quick, while static deployments stay read-only and safe.
- The committed build is deployable without a build step on the host; redeploying a prior commit is the rollback path.
- A durable shared URL is still deferred: the x86 `vmfarm` host was unreachable at first-deploy time, so the recorded URL is the local static server.
- The frozen prototype is a reliable reference, but extracted markup must be regenerated deliberately when it changes.
