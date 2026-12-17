# F08 — Studio: file-backed docs + hot-reload + real diffs + UI sandbox

- Date: 2026-11-23
- Status: proposed
- Source: Gemini conversation turn 2 ("Live Document & Design Canvas": watch the repo via
  `inotify`/`fsnotify`, hot-reload an embedded renderer in <50 ms with inline diff highlights;
  Milkdown/TipTap for rich docs, sandboxed iframe with HMR for UI designs, PDF.js) and wiring
  roadmap item 5.
- Depends on: F01 (daemon seam), F06 (real OpenCode diffs / `file:edited`).
- Ticket: "F08: file-backed Studio" — see ticket backlog.
- Invariants: ADR 0003 (framework-free; a renderer library is allowed, a UI framework is not),
  ADR 0005 (studio workspace, doc/preview splitter), config truth.

## Intent / why

Studio should edit and preview **real files** from the active repo, hot-reload when the assistant (or
the user) changes them, and show real AI diffs to accept/revert — not a hardcoded sample with a
canned patch. This is the "changes the AI makes render and are visible for review as soon as
possible" promise.

## Current state

- `src/views/studio.ts`: a hardcoded sample Markdown doc (`createStudio` sets `input.value` to a
  fixed "Cluster Architecture Report"), a small custom Markdown renderer (`renderMarkdown`), a
  50/50 source/preview splitter (`mountSplitter`), doc/ui sub-modes, and a live UI sandbox.
- `requestDocEdit()` sets `state.pendingDocDiff` to a **canned** "GPU / NPU Benchmarks" string;
  Accept appends it to the textarea, Revert clears it. Nothing is read from or written to disk.
- `applyUiMutation()` toggles a canned `ClusterControlWidget` between `compact`/`cyber`/`alert`.
- Edits do not persist; there is no file binding, no fsnotify, no real agent diff.

## Target behavior

1. **File binding:** Studio opens a real file from the active repo (selected via the explorer focus
   or a doc picker). Source pane loads file content from the daemon (`GET /api/files/:repo/*path`);
   edits save back (debounced) through the daemon. The office/DOCX path stays with Collabora (F09);
   Studio owns Markdown/text/code and UI files.
2. **Hot-reload:** subscribe to `WS /ws/files` (F01/F02). On a change to the open file — by the user,
   the assistant, or an external process — reload source + preview in <50 ms, preserving scroll and
   unsaved-edit safety (detect conflicts; do not clobber local edits silently).
3. **Real diffs:** when OpenCode (F06) proposes a change, show a real diff banner (before/after or
   inline highlights) with **Accept Patch / Revert**. Accept applies to the file; Revert discards.
   Replace the canned `requestDocEdit` string with the agent's actual proposed diff.
4. **Richer renderer:** keep instant local Markdown preview; optionally upgrade to a richer renderer
   (Milkdown/TipTap) or add PDF.js for PDFs, self-hosted. The custom renderer is the offline fallback.
5. **Live UI sandbox:** for UI files, render in a sandboxed `<iframe>` that hot-reloads on change
   (HMR or reload). Keep the existing theme-mutation demo as the offline fallback.
6. When the daemon is absent, fall back to the current in-memory sample behaviour (offline gate green).

## Contract / interface

- New `src/data/studio-files.ts` seam: read/write/subscribe for the open file; live vs in-memory fallback.
- Consume `file:edited` (F06) and `tree:updated` (F02); emit `studio:save`, `studio:diff-accept`.
- Keep the doc/preview `SplitContainer` and doc/ui sub-modes; keep `state.pendingDocDiff` as the diff
  carrier but source it from the real agent.

## Acceptance criteria

1. Opening a real Markdown file shows its actual content; editing saves to disk (daemon present).
2. An external or agent change to the open file hot-reloads source + preview in <50 ms without losing
   scroll; a local unsaved edit is not silently overwritten.
3. An agent-proposed diff renders with Accept/Revert; Accept writes the file, Revert discards.
4. A UI file renders in a sandboxed iframe and reloads on change.
5. With the daemon stopped, Studio is identical to today (sample doc, canned diff, demo widget),
   38 smoke checks pass (studio splitter, preview, sandbox).
6. `npm run check` green offline; any renderer library is self-hosted (no CDN).

## Verification

- Unit tests for conflict detection, diff apply/revert, and fallback selection.
- Smoke: daemon-absent Studio unchanged; gated `--daemon` check that a file edit hot-reloads and a diff
  Accept writes the file.
- `npm run check`, `git diff --check`.

## Out of scope / non-goals

- No DOCX editing here (that is Collabora/F09). No change to the studio workspace ratios.
- Do not remove the in-memory fallback or the demo UI mutations.
- No UI framework migration; a renderer/iframe is fine.

## Left to the builder

Choose the renderer upgrade (keep custom vs Milkdown/TipTap), the save debounce, and the
conflict-resolution UX. Keep hot-reload <50 ms. Do not commit unless requested.