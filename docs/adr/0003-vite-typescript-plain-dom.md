# ADR 0003: Vite + TypeScript with plain DOM and build-time Tailwind

- Status: Accepted
- Date: 2026-11-22

## Context

The prototype is a single HTML file using the Tailwind CDN. It runs, but it is hard to navigate, has no type checking and cannot be unit tested. We considered React/Vue/Svelte and a component framework, plus keeping the CDN.

## Decision

Use Vite + TypeScript with small plain-DOM modules. No UI framework in phase 1. Tailwind is compiled at build time via PostCSS while preserving the prototype's `gh-*` tokens and their `-rgb` variants. `tsc --noEmit`, Node unit tests and a headless-Chromium smoke test form one `npm run check` gate. `dist/` is committed with `base: './'`.

## Consequences

- No framework runtime; modules stay small and each view owns its DOM.
- Types catch schema drift between config and the shell early.
- The build is self-contained — no CDN dependency at runtime — and can be served from any path.
- A future framework migration would need a new view adapter, but the config and view contracts would survive.
