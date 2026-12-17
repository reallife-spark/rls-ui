# ADR 0015: Office assistant loop through the loopback daemon

- Status: Accepted
- Date: 2026-11-24
- Implements: F09 / issue #12
- Invariants: ADR 0009 (WOPI lock, private bind, no force path), ADR 0010 (optional loopback daemon), ADR 0014 (config truth, no hardcoded address in `src/`), `rls-doc` CLI unchanged

## Context

The office bridge (ADR 0009) lets humans edit shared DOCX files in Collabora and lets an agent edit them through the `rls-doc` CLI, with a WOPI lock refusing human-overlapping writes. F09 asks for a closed loop in the UI: assistant quick actions in the OpenCode pane create and append documents, the refusal is visible, and the office editor/manifest/explorer/graph refresh. The spec deliberately leaves the wrapping strategy and quick-action UX to the builder.

## Decision

- **The daemon shells to `rls-doc`; it does not wrap WOPI itself.** `server/office.go` adds `office.wopiBaseUrl` to `config/daemon.json`, validates it with the same loopback-only origin parser as the OpenCode upstream, and negotiates an `office` capability only when it is set. `POST /api/office/create` and `POST /api/office/{name}/append` validate a plain `.docx` name and 1–20000 characters of text, then run the Python bridge with a strict argv via `exec.CommandContext` (no shell, no interpolation). WOPI `GET_LOCK`/`PutFile`, OOXML assembly and editor-URL discovery remain the single responsibility of `tools/rls-doc/rls_doc.py`, so the UI path and the CLI cannot drift.
- **Lock refusal is a first-class result.** `rls_doc.py` raises `LockRefused` and exits `3` (distinct from generic failures); the daemon maps that to HTTP 409 `{ "ok": false, "locked": true, "error": "document is open in Collabora; ask the operator to close it" }`. There is no force path. The browser renders the message in the pane and leaves the document untouched.
- **`OfficeClient` is a seam, not a hardcoded host.** `src/data/office-client.ts` posts only to the daemon base URL and only when the daemon is enabled, available and advertises `office`. Offline, or with an empty upstream, it performs no network request and the quick actions keep the canned simulated reply — the 48-check offline gate is unchanged. The active client is re-created after the daemon probe, like the OpenCode provider.
- **Quick actions and refresh.** The pane exposes **Draft report** and **Append section** inputs. A successful create selects the new document; every write emits an `office:refresh` event (event bus plus DOM `CustomEvent`). `vm.ts` refreshes the manifest, document selector and editor iframe; `file-explorer.ts`'s existing `loadOfficeManifest()` refreshes the office tree and graph. The shared leaf stays mounted across workspace switches.
- **`rls-doc` CLI is untouched apart from the distinguishable exit code**; its commands, JSON output and README examples still work.
- **`npm run smoke:office` is the gated check.** It starts a real Python WOPI host on loopback plus a mock Collabora discovery responder and a daemon using `config/daemon.office-smoke.json`, then runs `--daemon --collab --office`. It proves create → manifest → editor → explorer/graph and a held-lock refusal that writes nothing. The WOPI host gained an `RLS_WOPI_BIND` override so the fixture can bind loopback. No model or credentials are involved.

## Consequences

- The browser never learns the WOPI address; loopback validation and the no-auth daemon posture keep the new endpoints local.
- Adding a second office write action means one endpoint and one `rls-doc` action, not a second WOPI implementation.
- A live Collabora human-edit round trip remains a manual pre-release check; the gate covers the assistant write and refusal paths with a mock editor.
- Write results no longer depend on editor discovery: `rls-doc` makes `editorUrl` best-effort, so a slow discovery cannot turn a completed `PutFile` into a failure and skip the UI refresh. Timeouts are layered browser (35s) > daemon (25s) > Python (8s per WOPI call, 4s discovery), and a 409 from `PutFile` carrying `X-WOPI-Lock` is reported as the same lock refusal as an up-front `GET_LOCK` — covering a human acquiring the lock mid-write.
- Loopback validation happens when the daemon starts; the Python bridge re-resolves the configured host per request. The config is operator-controlled, so this is acceptable for the no-auth local posture, but the "loopback-only" claim is not re-checked after startup.
- Gate counts: offline 48, daemon 61, OpenCode 68, collaboration 64, office 84.
