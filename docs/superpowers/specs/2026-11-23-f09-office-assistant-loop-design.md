# F09 — Office: wire the assistant into the collaborative work surface

- Date: 2026-11-23
- Status: proposed
- Source: Locked decision 2026-11-23 ("the Collabora office panel is the area where the assistant
  does the work and the user can change things manually"); ADR 0009; Gemini conversation turn 2
  (collaborative AI canvas) and wiring roadmap item 5.
- Depends on: F01 (daemon seam), F06 (live OpenCode). Office bridge itself is already live.
- Ticket: "F09: office assistant loop" — see ticket backlog.
- Invariants: ADR 0009 (WOPI lock guard, no force path, private-bind, config-driven endpoints),
  ADR 0005 (`vm` workspace id retained), config truth.

## Intent / why

The office editor is live and the user can already edit manually in Collabora. But the **assistant
side is not wired into the UI**: agent document edits happen through the separate `rls-doc` CLI while
the OpenCode pane stays simulated. This track closes the loop so the assistant can create/append
documents that appear live in the office panel, while a human editing holds the WOPI lock and the
assistant refuses to clobber it. This is the product promise the user explicitly chose to keep.

## Current state

- `src/views/vm.ts` embeds the Collabora iframe, resolves the editor URL from WOPI discovery
  (`data/office.ts:resolveEditorUrl`), offers a document selector + "Open in tab". Live and verified.
- `tools/rls-doc/rls-doc` (Python stdlib CLI) does `list / read / create / append / editor-url`;
  `create`/`append` call `GET_LOCK` first and exit non-zero if a human holds the lock. **No force path.**
- `deploy/office/wopi-host.py` implements CheckFileInfo/GetFile/PutFile/LOCK/… + `/manifest.json` +
  CORS discovery proxy. The `office` repo tree + graph load from the manifest
  (`file-explorer.ts:loadOfficeManifest`).
- The OpenCode pane (`views/opencode.ts`) is simulated; its `vm/office/collabora` keyword reply just
  tells the user to open the workspace. Nothing in the UI actually writes a document.

## Target behavior

1. The assistant can act on office documents **from the OpenCode pane**: a prompt or quick action
   ("draft a report", "append a section") routes to a daemon endpoint that performs the WOPI write
   (reuse `rls-doc`'s logic — `GET_LOCK` → `PutFile`/create), never a force path.
2. **Lock guard surfaced in the UI:** if a human holds the document's WOPI lock, the pane shows the
   lock message ("document is open in Collabora; ask the operator to close it") instead of writing.
3. The office editor reflects the assistant's change live (Collabora human/agent sync); the office
   repo tree + graph refresh from the manifest so a newly created document appears without manual copy.
4. The user can still edit manually at any time; manual edits hold the lock and block assistant writes
   (existing behaviour, now visible end-to-end).
5. Endpoints stay config-driven (`config/office.json` + `rls-ui:config`); no hardcoded host. When the
   office host is absent, the pane falls back to the current simulated reply (offline gate green).
6. Keep `rls-doc` CLI working unchanged for headless/agent use; the UI path reuses the same WOPI
   contract, not a divergent one.

## Contract / interface

- Daemon endpoint (F01) e.g. `POST /api/office/:doc/append` and `POST /api/office/create`, wrapping the
  WOPI lock + write; returns `{ ok, locked?, error? }`. Alternatively the daemon shells to `rls-doc`.
- OpenCode pane gains office quick actions; consume `file:edited`/office events; emit `office:refresh`.
- Reuse `fetchManifest` / `loadOfficeManifest` to refresh the office repo + graph after a write.

## Acceptance criteria

1. With office + daemon up, an assistant "create report" action produces a real DOCX on the shared
   volume; it appears in the office selector, explorer and graph, and opens in the editor.
2. An "append section" action adds real OOXML content visible in the editor.
3. With a human holding the lock, the assistant action is refused with the lock message; no write occurs.
4. Manual human editing still works and blocks assistant writes (two-browser manual gate).
5. With office/daemon absent, the pane is identical to today (simulated), 38 smoke checks pass; the
   16 collab checks still pass when office is up.
6. No force-write path exists; endpoints remain config-driven.

## Verification

- Extend `npm run smoke:collab` with an assistant-write scenario (create → manifest → editor) and a
   lock-refusal scenario.
- Python suites for the WOPI wrapper if added (`deploy/office`, `tools/rls-doc`).
- Manual two-browser live-sync release gate (unchanged).
- `npm run check`, `git diff --check`.

## Out of scope / non-goals

- No virtual desktop / noVNC here (that is F10, deferred).
- No change to the WOPI protocol, the lock semantics, or the private-bind security model.
- Do not add a force path or a credential.

## Left to the builder

Choose daemon-wraps-WOPI vs daemon-shells-to-`rls-doc`; design the office quick actions and lock
message UX. Keep the human live-sync manual gate. Do not commit unless requested.