# ARM-native Collabora office bridge for rls-ui

**Branch:** `feat/arm-collabora-office` (cut from `77abce6`, the tip of `feat/genoffice-collab`)
**Supersedes:** ADR 0008 / PR #3 (delivered, not merged)
**Date:** 2026-11-22
**Spike evidence:** `https://github.com/reallife-spark/rls-ui` is private; the throwaway spike lives in `/tmp/opencode/collabora-spike/` locally and `agx64:/tmp/opencode/collabora-spike/` remotely. Its containers are stopped; files are retained as reference.

## Goal

Replace the x86 GenOffice + noVNC + MCP bridge with an ARM-native office stack: Collabora CODE `arm64` plus a minimal WOPI host on `agx64`. An operator and human collaborators edit the same DOCX in real time inside the cockpit; the OpenCode agent reads and writes the same files at file level through a new `rls-doc` CLI. No MCP anywhere, no secret token file, no virtual desktop/X11/VNC stack, no hardcoded endpoint addresses in source.

## Decided architecture (not open for redesign in this plan)

```
 browser / cockpit                    agx64 (aarch64, 192.168.178.21)
 ┌────────────────────────┐          ┌──────────────────────────────────┐
 │ vm workspace (kept id) │  iframe  │ collabora/code:latest-arm64:9980│
 │ #office-editor-frame   │─────────▶│ /hosting/discovery → urlsrc      │
 │ #office-doc-selector   │          └───────────────┬──────────────────┘
 │ #office-status         │                          │ WOPISrc (internal DNS)
 └───────────┬────────────┘                          ▼
             │ manifest fetch            ┌──────────────────────────────────┐
             └──────────────────────────▶│ wopi:8090 (python stdlib)        │
                                         │ /manifest.json, CheckFileInfo,   │
 OpenCode agent ── rls-doc CLI ─────────▶│ GetFile, PutFile, LOCK/UNLOCK    │
                                         │ bind mount: /srv/docs            │
                                         └──────────────────────────────────┘
```

Decisions pinned by the spike and the accepted design:

| Topic | Decision |
|---|---|
| Office engine | `collabora/code:latest-arm64`, native `arm64`, product 26.04.6.2. Do not pin the image digest; `latest-arm64` is the agreed tag. |
| Collabora config | `aliasgroup1=http://wopi:8090`; `extra_params=--o:ssl.enable=false --o:ssl.termination=false --o:logging.level=warning`. Plain HTTP on a private LAN; discovery must report `external-http` and an `http` `urlsrc`. |
| WOPI protocol | Stdlib Python host. Collabora 26.04 sends `X-WOPI-Override: LOCK` for lock operations, so accept both `X-WOPI-Operation` and `X-WOPI-Override`. |
| Access token | `access_token=rls-local` is a fixed, non-secret WOPI protocol parameter. Host requires only its presence. No secret file, no env-derived bearer token, no auth layer. Security boundary is the private-interface bind plus the LAN firewall. |
| WOPI URL split | Collabora must use `http://wopi:8090/wopi/files/<name>` (compose DNS). The browser must use the host-reachable manifest URL. These are two different addresses by design. |
| Editing roles | Operator + human collaborators get live cursors via the iframe. OpenCode uses `rls-doc`; it is a file-level writer, not a live cursor. `rls-doc` refuses to write a document while Collabora holds its WOPI lock. |
| Workspace ids | Keep `cockpit`, `studio`, `vm` in `config/workspaces.json`. The `vm` view id stays but renders the Collabora editor; only visible labels change to "Office". |
| Endpoint config | All addresses live in `config/office.json` and are overridable at runtime via the existing `rls-ui:config` localStorage key. No IP, hostname, port or browser revision hash in `src/`, `config/` or `scripts/`. |
| Spike caveat | Headless Chromium's DOM status bar is stale, so a strict single-run "B updates the instant A types" assertion could not be captured. Collabora's two-session/shared-lock behavior and save round-trip are proven; a manual two-browser check is a release gate in Phase 5. |

## File map

**Create**

- `docs/adr/0009-arm-collabora-office-bridge.md`
- `config/office.json`
- `src/data/office.ts`
- `tests/office.test.ts`
- `deploy/office/compose.yml`
- `deploy/office/wopi-host.py`
- `deploy/office/test_wopi_host.py`
- `deploy/office/seed-docs.py`
- `deploy/office/.env.example`
- `tools/rls-doc/rls-doc` (executable wrapper)
- `tools/rls-doc/rls_doc.py`
- `tools/rls-doc/test_rls_doc.py`
- `.opencode/skills/rls-doc/SKILL.md`

**Modify**

- `docs/adr/0008-genoffice-human-ai-office-bridge.md`, `README.md`, `GLOSSARY.md`, `docs/spec.md`, `AGENTS.md`
- `src/types.ts`, `src/persistence.ts`, `src/shell.ts`, `src/data/repositories.ts`, `src/views/file-explorer.ts`, `src/views/vm.ts`, `src/views/markup.ts`, `src/state.ts`
- `config/workspaces.json`, `.opencode/opencode.jsonc`, `package.json`, `package-lock.json`, `scripts/smoke.mjs`
- `tests/config.test.ts` (extend for the `office` section)

**Delete**

- `deploy/genoffice/` (all four files)
- `.opencode/skills/genoffice/SKILL.md`

**Expected historical residue** after the deletion pass: `docs/adr/0008-*.md`, `docs/adr/0009-*.md` and `docs/conversation.md` may still mention GenOffice/MCP/noVNC. No other tracked file may.

---

## Phase 1 — Decision record and runtime config

### Task 1.1 — Record the superseding ADR

**Files:** `docs/adr/0009-arm-collabora-office-bridge.md`, `docs/adr/0008-genoffice-human-ai-office-bridge.md`

1. Create ADR 0009 with `Status: Accepted`, `Date: 2026-11-22`, `Supersedes: 0008`.
2. Context: GenOffice Linux is x86_64 only; `agx64` is aarch64; the old stack required an x86 host, noVNC, an MCP server and a mode-`0600` token file. Include the spike evidence table from the Goal section plus the five findings in the Decided architecture table.
3. Decision: the bullets from the Decided architecture table, stated as decisions.
4. Consequences: operator/human live editing plus agent file-level editing; no credential to install; no x86 dependency; manual two-browser sync check required before release; lock-guarded agent writes.
5. In ADR 0008 change `Status: Accepted` to `Status: Superseded by [0009](0009-arm-collabora-office-bridge.md)` and add a one-line pointer under the title.

**Tests:** none (documentation).
**Commit:** `docs: supersede GenOffice bridge with ARM Collabora ADR`

### Task 1.2 — Add the office config section (test first)

**Files:** `tests/config.test.ts`, `src/types.ts`, `config/office.json`, `src/persistence.ts`

1. Red: extend `tests/config.test.ts` with a case asserting `mergeConfig(BASE_CONFIG, { office: { editorBaseUrl: 'http://editor' } })` keeps `wopiBaseUrl`, `manifestUrl` and `document` from the baseline, and that `BASE_CONFIG.office.document === 'welcome.docx'`.
2. `src/types.ts`: add
   ```ts
   export interface OfficeConfig {
     editorBaseUrl: string;   // http(s) origin of Collabora, no path
     wopiBaseUrl: string;     // host-reachable origin of the WOPI host
     manifestUrl: string;     // host-reachable manifest URL
     document: string;        // default DOCX name shown in the editor
   }
   ```
   and `office: OfficeConfig` on `RlsConfig`.
3. `config/office.json`: `{"editorBaseUrl": "", "wopiBaseUrl": "", "manifestUrl": "", "document": "welcome.docx"}`. Empty URLs mean "not configured" and keep the offline UI green.
4. `src/persistence.ts`: import `baseOffice`, add `office: baseOffice` to `BASE_CONFIG`, and add `'config/office.json': JSON.stringify(config.office, null, 2) + '\n'` to the `saveToRepo()` files map.
5. Green: `npm test`.

**Commit:** `feat: add overridable office config section`

### Task 1.3 — Office URL helpers (test first)

**Files:** `src/data/office.ts`, `tests/office.test.ts`

1. Red: `tests/office.test.ts` covers, with a stubbed global `fetch`:
   - `wopiFileUrl('http://wopi:8090', 'my doc.docx')` encodes the name and yields `.../wopi/files/my%20doc.docx`.
   - `buildEditorUrl('http://host:9980/browser/abc/cool.html?', wopiFileUrl(...))` appends `WOPISrc=<encoded>` and a non-secret `access_token=rls-local` without duplicating `?`.
   - `parseDiscoveryActions(xml)` selects `<action ext="docx" name="edit">` and returns its `urlsrc`; `view` and other extensions are ignored.
   - `resolveEditorUrl({ editorBaseUrl: '', ... })` resolves to `null` without fetching.
   - Discovery whose `urlsrc` is `https` while `editorBaseUrl` is `http` rejects with a message naming both values (misconfig diagnostic, no silent rewrite).
   - `fetchManifest` returns sorted names and rejects on a non-OK response.
2. Implement `src/data/office.ts` exporting `wopiFileUrl`, `wopiContentsUrl`, `buildEditorUrl`, `parseDiscoveryActions`, `resolveEditorUrl`, `fetchManifest`. Use `DOMParser` for discovery XML and the `URL` API for query composition. Cache discovery results in a module-level `Map<string, string>` keyed by `editorBaseUrl`. Never hardcode a host, port or browser revision.
3. Green: `npm test && npx tsc --noEmit`.

**Commit:** `feat: resolve Collabora editor URLs from discovery`

### Task 1.4 — Expose office endpoints in Settings

**Files:** `src/persistence.ts`, `src/shell.ts`

1. Add `setOfficeOverride(patch: Partial<OfficeConfig>): void` to `src/persistence.ts`, merging into `loadOverrides().office` before writing.
2. In `buildSettingsPanel()` add a labelled "Office (Collabora)" block with three inputs: `#rls-office-editor-url`, `#rls-office-wopi-url`, `#rls-office-document`, prefilled from `config.office`. Derive `manifestUrl` as `${wopiBaseUrl}/manifest.json` unless already overridden.
3. On `change`, call `setOfficeOverride(...)` and set `#rls-settings-status` to `Saved to rls-ui:config — reload to apply`. Do not re-mount views mid-edit.
4. Keep **Export JSON** and **Save to repo** working with the new section.

**Tests:** extend the smoke settings check in Phase 3 to assert the three inputs exist and that changing one writes `rls-ui:config`.
**Commit:** `feat: allow runtime office endpoint overrides in Settings`

---

## Phase 2 — ARM office stack

### Task 2.1 — Production WOPI host (test first)

**Files:** `deploy/office/wopi-host.py`, `deploy/office/test_wopi_host.py`

1. Copy the spike `wopi-host.py` as the starting point. Rename env vars to `RLS_DOCS_DIR` (default `/srv/docs`), `RLS_WOPI_PORT` (default `8090`), `RLS_EDITOR_PUBLIC_URL`, `RLS_DEBUG` (default false).
2. Remove the unconditional `WOPI POST headers` debug print; keep it behind `RLS_DEBUG`.
3. Keep the full WOPI surface: `/health`, `/manifest.json`, CheckFileInfo (`GET /wopi/files/<name>`), GetFile (`GET .../contents`), PutFile (`POST .../contents`), and file-level `LOCK`/`REFRESH_LOCK`/`UNLOCK`/`UNLOCK_AND_RELOCK`/`GET_LOCK` accepting **both** `X-WOPI-Operation` and `X-WOPI-Override`.
4. Change two spike behaviors:
   - Allow `POST .../contents` for a name that does not yet exist (needed by `rls-doc create`) when there is no current lock; keep traversal validation and reject `/`, `\`, `.` and `..` in file ids.
   - Before `os.replace(tmp, target)`, `os.chown(tmp, st.st_uid, st.st_gid)` using the existing file's stat. Collabora writes as root inside the bind mount; without this the operator cannot edit the file from the host.
5. Add CORS headers to every response (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: X-WOPI-*, Content-Type`) and implement `do_OPTIONS`, because the cockpit is served from a different origin than the WOPI host.
6. `PostMessageOrigin` in CheckFileInfo must come from `RLS_EDITOR_PUBLIC_URL`, not a literal.
7. Test with `unittest` + a `ThreadingHTTPServer` bound to port 0 over a `tempfile.TemporaryDirectory`:
   - CheckFileInfo returns `UserCanWrite: true`, `SupportsLocks: true` and the configured `PostMessageOrigin`.
   - `LOCK` via `X-WOPI-Override` returns 200 with `X-WOPI-Lock`; PutFile with a matching lock changes bytes; PutFile with a mismatched lock returns 409 with the current lock header; `UNLOCK` clears it.
   - PutFile to a new name creates the file and it appears in `/manifest.json`.
   - `/../secret` and `..` file ids are rejected (404/400).
   - Ownership preservation is asserted only when the test runs as root; otherwise skip with a clear reason.
8. Green: `python3 -m unittest discover -s deploy/office -v`.

**Commit:** `feat: add production WOPI host for Collabora`

### Task 2.2 — Compose stack and seed document

**Files:** `deploy/office/compose.yml`, `deploy/office/seed-docs.py`, `deploy/office/.env.example`

1. `compose.yml` with two services:
   - `wopi`: `python:3.11-alpine`, `command: python3 /srv/wopi-host.py`, read-only mount of `./wopi-host.py`, mount `${RLS_SHARED_DOCS:?}:/srv/docs`, publish `${RLS_BIND_HOST:?}:8090:8090`, env `RLS_DOCS_DIR=/srv/docs`, `RLS_WOPI_PORT=8090`, `RLS_EDITOR_PUBLIC_URL=${RLS_EDITOR_PUBLIC_URL:?}`, `restart: unless-stopped`, healthcheck `wget -qO- http://127.0.0.1:8090/health`.
   - `collabora`: `collabora/code:latest-arm64`, env `aliasgroup1=http://wopi:8090` and the `extra_params` string from the Decided architecture, publish `${RLS_BIND_HOST:?}:9980:9980`, `cap_add: [MKNOD]`, `restart: unless-stopped`. Do not mount the docs into Collabora: it accesses files only through WOPI.
2. `seed-docs.py`: adapt `make-seed.py` from the spike into a callable `write_docx(path, paragraphs)` plus a CLI that writes `welcome.docx` with the paragraphs `Welcome to Real-Life Spark UI` and `Edit this file in Collabora or with rls-doc.` It must be idempotent — never overwrite an existing file. Escape XML text.
3. `.env.example` with commented placeholders: `RLS_BIND_HOST=<private-LAN-ip>`, `RLS_SHARED_DOCS=<absolute-path>`, `RLS_EDITOR_PUBLIC_URL=http://<private-LAN-ip>:9980`.
4. Verify on `agx64` after copying the directory: `docker compose config -q`, then `docker compose up -d`; assert `/health`, `/manifest.json`, `/hosting/discovery` and `/hosting/capabilities` respond, and that the docx `edit` `urlsrc` scheme matches `RLS_EDITOR_PUBLIC_URL`.

**Commit:** `feat: add ARM Collabora compose stack and seed document`

### Task 2.3 — Cockpit Office view and manifest wiring

**Files:** `src/views/markup.ts`, `src/views/vm.ts`, `src/views/file-explorer.ts`, `src/data/repositories.ts`, `src/state.ts`, `src/shell.ts`, `config/workspaces.json`

1. `src/views/markup.ts`: replace `vmMarkup` with `officeMarkup` containing `#view-office-workspace`, a header strip `agx64 :: Collabora CODE (arm64)`, `#office-doc-selector`, `#office-status`, `#office-screen-area`, and a `#office-open-tab` button. Remove all noVNC/VNC/framebuffer/AI-pointer strings and the `data-vm-*` controls. Change the center header mode button to `▣ Office` and `#controls-vm` to a `Collabora · arm64` badge.
2. `src/views/vm.ts`: keep the exported `createVm` name and registry id so the workspace tree and smoke's workspace switching stay stable. Rewrite it to:
   - read `ctx.config.office`; when either base URL is empty, set `#office-status` to `Office not configured — set URLs in Settings` and leave the placeholder panel;
   - otherwise `fetchManifest(office.manifestUrl)` → populate `#office-doc-selector` (preselect `office.document` when present), then `resolveEditorUrl(office)` → create `<iframe id="office-editor-frame">` with `src`, `title="Collabora Editor"` and `allow="clipboard-read; clipboard-write; fullscreen"`, replacing the placeholder;
   - rebuild the iframe `src` when the selector changes;
   - `#office-open-tab` opens the current editor URL in a new tab with `noopener`;
   - handle fetch failures by showing a plain-text error in `#office-status`, never leaving a blank pane.
3. Remove `toggleVmInputCapture`, `resetVmGuestWindows` and `triggerAiVmAutomation` from `src/views/vm.ts`, their import and listeners from `src/shell.ts`, `vmInputCaptured` from `src/state.ts`, and the `rls:vm-automate` dispatch. Keep terminal command `vm` working as a workspace switch; update its human-readable text from "VM" to "Office".
4. `config/workspaces.json`: in `vm-leaf`, remove `novncUrl` and set `"state": {}`. Keep the 18/50/32 and 75/25 ratios and the shared leaves untouched.
5. `src/data/repositories.ts`: remove `manifestUrl?` from `Repository`; set the `office` label to `office (Collabora shared)` and cwd to `agx64:/srv/docs`; delete the hardcoded `100.112.24.80` URL.
6. `src/views/file-explorer.ts`: change `loadOfficeManifest(manifestUrl: string)`, skip when the URL is empty, and call it from `createFileExplorer(ctx)` with `ctx.config.office.manifestUrl`. Change the option label to `office (Collabora shared)`.
7. Tests: add `tests/office-view.test.ts` asserting `officeMarkup` contains `office-editor-frame` and contains no `novnc`, `VNC` or `6080` substring.

**Commit:** `feat: embed Collabora editor in the repurposed vm workspace`

---

## Phase 3 — Agent bridge: `rls-doc`

### Task 3.1 — CLI (test first)

**Files:** `tools/rls-doc/rls_doc.py`, `tools/rls-doc/rls-doc`, `tools/rls-doc/test_rls_doc.py`

1. Python 3 stdlib only (`urllib.request`, `zipfile`, `xml.etree.ElementTree`, `json`). Env: `RLS_WOPI_URL`, `RLS_EDITOR_URL`, both overridable with `--wopi-url` / `--editor-url`. Add `access_token=rls-local` to every WOPI request. No token file, no auth, no MCP.
2. Commands:
   - `list` → print the manifest JSON.
   - `read <name> [--format text|json]` → CheckFileInfo + GetFile, unzip `word/document.xml`, return paragraph text joined by newlines; JSON adds name, size and version.
   - `create <name> --text <text> | --markdown <path>` → build a minimal DOCX with the zip recipe from `make-seed.py`, POST it to `.../contents`, print `{status, name, editorUrl}`.
   - `append <name> --text <text>` → read current text, rebuild with one more paragraph, PUT back.
   - `editor-url <name>` → parse discovery XML for `action[@ext='docx'][@name='edit']/@urlsrc` and print the full editor URL.
3. Before any `create`/`append`, call `GET_LOCK`. If a lock is held, exit non-zero with `document is open in Collabora; ask the operator to close it` and do not force an overwrite.
4. Wrapper `tools/rls-doc/rls-doc`: `#!/bin/sh; exec python3 "$(dirname "$0")/rls_doc.py" "$@"`; `chmod +x`.
5. Tests with `unittest` + a local stub HTTP server: DOCX round-trip (create → read → append → read), `list`, `editor-url` from stub discovery, and lock refusal.
6. Green: `python3 -m unittest discover -s tools/rls-doc -v`.

**Commit:** `feat: add rls-doc file-level agent bridge`

### Task 3.2 — Replace the vendored agent skill

**Files:** `.opencode/skills/genoffice/SKILL.md` (delete), `.opencode/skills/rls-doc/SKILL.md` (create), `.opencode/opencode.jsonc`

1. Delete `.opencode/skills/genoffice/SKILL.md`.
2. Create a short `rls-doc` skill with frontmatter `name: rls-doc` and a description that triggers on DOCX/Office/Collabora/shared-document requests. Reference the five commands, the two env vars, the lock rule, and the fact that edits are file-level rather than live cursors. Point to `tools/rls-doc/rls-doc` and the office settings in the cockpit.
3. `.opencode/opencode.jsonc`: delete the whole `mcp` block, leaving only `{"$schema": "https://opencode.ai/config.json"}` (with a comment that project skills are auto-discovered from `.opencode/skills/`). Verify no `mcp`, `genoffice`, `3093` or `token` string remains.

**Commit:** `feat: replace GenOffice MCP skill with rls-doc`

---

## Phase 4 — Remove the obsolete stack and rewrite verification

### Task 4.1 — Delete GenOffice/MCP/noVNC artifacts

**Files:** `deploy/genoffice/` (delete), `package.json`, `package-lock.json`, `scripts/smoke.mjs`

1. `rm -rf deploy/genoffice`.
2. `package.json`: remove `@modelcontextprotocol/sdk` from `devDependencies`; run `npm install` to refresh `package-lock.json`.
3. `scripts/smoke.mjs`: replace `runCollabChecks` entirely. New required env: `RLS_OFFICE_BASE_URL`, `RLS_WOPI_BASE_URL`. Keep the existing offline checks and the `--url`/`RLS_SMOKE_URL` seam untouched. New gated checks:
   - discovery, capabilities, WOPI `/health` and `/manifest.json` reachable;
   - `rls-doc create` equivalent via a direct WOPI PutFile of a minimal DOCX built in the harness (no MCP SDK), then manifest lists the new name and GetFile bytes contain the marker text;
   - seed `localStorage['rls-ui:config']` with `{office:{editorBaseUrl, wopiBaseUrl, manifestUrl, document}}` and reload, proving runtime config works without a rebuild;
   - `vm` workspace embeds `#office-editor-frame` whose `src` starts with `RLS_OFFICE_BASE_URL` and contains an encoded `WOPISrc` pointing at `RLS_WOPI_BASE_URL` — no literal `6080` check;
   - office repo selection shows the manifest files and the graph reports `N nodes · ...` for them;
   - Settings exposes the three office inputs and editing one writes `rls-ui:config`.
4. Update the doc comment at the top of `runCollabChecks` from "MCP → OOXML → cockpit DOM" to "WOPI → OOXML → cockpit DOM".

**Commit:** `refactor: remove MCP and GenOffice from harness and deps`

### Task 4.2 — Documentation pass

**Files:** `README.md`, `GLOSSARY.md`, `docs/spec.md`, `AGENTS.md`

1. `README.md`: replace the entire "GenOffice human + AI office bridge" section with an "ARM Collabora office bridge" section containing:
   - the agx64 deploy recipe (`scp deploy/office`, `.env`, `seed-docs.py`, `docker compose up -d`);
   - the endpoint table (`9980` Collabora, `8090` WOPI/manifest) and the private-bind warning;
   - how to set the three URLs in Settings or via `rls-ui:config`;
   - `rls-doc` command examples and the lock rule;
   - the new `npm run smoke:collab` env and check count from the actual run output.
   - Remove the token-file recipe, `opencode mcp list` and the `100.112.24.80` / `6080` addresses.
2. `GLOSSARY.md`: delete the GenOffice, GenOffice MCP bridge, noVNC URL and shared workspace (`GENOFFICE_ALLOWED_ROOTS`) entries; add **Collabora CODE**, **WOPI host**, **WOPI lock**, **rls-doc**, **Office repository** (redefined for the new manifest) and **Office config**. Keep the existing layout/config terms.
3. `docs/spec.md`: update the view table (`vm` → Collabora editor), interaction model, data model (office manifest from runtime config), build/verification section (new env/check count), and backend roadmap item 5 (replace the noVNC/MCP text with Collabora + rls-doc).
4. `AGENTS.md`: change the invariant for the third workspace to "`vm` keeps its id but hosts the Collabora editor"; update the wiring roadmap item 5 and remove the VNC/MCP tool sentence. Keep all layout/resizer invariants intact.
5. Verify with `grep -rilE 'genoffice|mcp|novnc|100\.112\.24\.80|3093|6080' --exclude-dir=node_modules --exclude-dir=.git .` that residue is limited to the three historical files listed in the File map.

**Commit:** `docs: document ARM Collabora stack and remove MCP guidance`

### Task 4.3 — Decommission the old host (after cutover is verified)

1. On `raxxaramd-ts`: `docker compose -f /tmp/rls-genoffice-build/compose.yml down` (or `docker rm -f rls-genoffice`) and confirm ports `3093`, `6080`, `8090` are closed on the private interface.
2. Remove `/home/raxxar/.config/rls-ui/genoffice-token` on that host and `~/.config/rls-ui/genoffice-token` on the OpenCode machine.
3. Close PR #3 with a short comment linking ADR 0009 and stating that the ARM stack supersedes it; do not merge. Keep issue #2 open until the Phase 5 evidence is posted, then close it.

**Commit:** none (infrastructure action).

---

## Phase 5 — End-to-end verification and deployment

### Task 5.1 — Deploy and prove the stack on agx64

1. Copy `deploy/office/` to `agx64:/home/raxxar/rls-office`; create `.env` from `.env.example` with the real LAN IP, `/home/raxxar/rls-shared-docs` and the public editor URL.
2. `python3 seed-docs.py "$RLS_SHARED_DOCS/welcome.docx"` (idempotent), then `docker compose up -d`.
3. Confirm `docker image inspect collabora/code:latest-arm64 --format '{{.Architecture}}'` prints `arm64`, and that discovery reports `external-http` with an `http` docx `edit` `urlsrc`.
4. Run `python3 -m unittest discover -s deploy/office -v` and `python3 -m unittest discover -s tools/rls-doc -v` on the host or locally against the host URLs.
5. Run `tools/rls-doc/rls-doc list`, `read welcome.docx`, `create rls-agent-smoke.docx --text 'Created by OpenCode via rls-doc'`, `read rls-agent-smoke.docx` and `append`. Confirm the manifest and GetFile bytes agree.
6. **Manual live-sync gate:** open the cockpit editor URL in two real browsers on LAN machines, type in A, watch B update without reload, and save from B. Confirm the shared file's OOXML contains the edit. This closes the spike caveat.
7. Set the office URLs in the deployed cockpit via Settings (or let the smoke harness seed `rls-ui:config`), then run the URL-targeted gated smoke:
   ```bash
   RLS_SMOKE_URL=http://127.0.0.1:4173/ \
   RLS_OFFICE_BASE_URL=http://<lan-ip>:9980 \
   RLS_WOPI_BASE_URL=http://<lan-ip>:8090 \
   npm run smoke:collab
   ```
8. `npm run check` offline must stay green; rebuild and commit `dist/` with the empty default office config.

### Task 5.2 — Final gates before declaring done

Run all of these and paste the output into issue #2:

```bash
npm test
python3 -m unittest discover -s deploy/office -v
python3 -m unittest discover -s tools/rls-doc -v
npx tsc --noEmit
npm run build
npm run check
RLS_SMOKE_URL=http://127.0.0.1:4173/ npm run smoke
RLS_SMOKE_URL=http://127.0.0.1:4173/ \
  RLS_OFFICE_BASE_URL=http://<lan-ip>:9980 \
  RLS_WOPI_BASE_URL=http://<lan-ip>:8090 \
  npm run smoke:collab
grep -rilE 'genoffice|mcp|novnc|100\.112\.24\.80|3093|6080' \
  --exclude-dir=node_modules --exclude-dir=.git .
git diff --check
cd /mnt/knowledge/home && bin/home status
```

Update the check counts in `README.md` and `docs/spec.md` from the real output; do not carry over the old 25/36 numbers.

## Risks and explicit non-goals

- **No authentication.** The WOPI host and Collabora listen only on `RLS_BIND_HOST`. Do not bind to `0.0.0.0` on a machine with a public interface. `access_token=rls-local` is a protocol placeholder, not a credential.
- **Write ownership.** Collabora runs as root inside the container. Task 2.1's pre-replace `chown` is mandatory, not cosmetic.
- **Headless sync assertion.** Do not replace the manual two-browser gate with a DOM counter assertion; the spike proved that counter is stale in headless Chromium.
- **Agent lock rule.** Do not add a `--force` write path. A human with the document open wins; the agent must report the lock and ask them to close it.
- **Scope.** This plan does not wire the OpenCode pane itself to a real server, does not add a PTY, and does not change the 18/50/32 or 75/25 layout. Those remain the existing roadmap items.
- **PR #3 / issue #2.** The GenOffice work stays as delivered history. Its PR is closed with a pointer, not merged; issue #2 is closed only with the Phase 5 evidence.
