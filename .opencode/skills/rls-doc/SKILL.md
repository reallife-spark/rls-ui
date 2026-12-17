---
name: rls-doc
description: Read, create and edit DOCX documents in the shared Collabora office repository on agx64. Use whenever the user asks for a Word document, DOCX, Office file, shared document, Collabora document, meeting notes, report, or wants to list, read, create or append a file in the cockpit's office repository. Edits are file-level; a human editing live in Collabora holds the WOPI lock and must close the document first.
---

# rls-doc — file-level office bridge

`tools/rls-doc/rls-doc` is a Python-stdlib CLI that talks to the WOPI host on agx64. It needs no external proxy or credential file and offers no live-cursor integration: OpenCode edits files at file level while human collaborators edit live in the Collabora iframe.

## Configuration

- `RLS_WOPI_URL` — host-reachable WOPI base URL (for example `http://<lan-ip>:8090`), also accepted as `--wopi-url`.
- `RLS_EDITOR_URL` — browser-reachable Collabora base URL (for example `http://<lan-ip>:9980`), also accepted as `--editor-url`.

The same endpoints are set at runtime in the cockpit under Settings → Office (Collabora), or through the `rls-ui:config` localStorage key.

## Commands

```sh
tools/rls-doc/rls-doc list
tools/rls-doc/rls-doc read welcome.docx
tools/rls-doc/rls-doc read welcome.docx --format json
tools/rls-doc/rls-doc create report.docx --text 'First paragraph'
tools/rls-doc/rls-doc create report.docx --markdown brief.md
tools/rls-doc/rls-doc append report.docx --text 'Another paragraph'
tools/rls-doc/rls-doc editor-url report.docx
```

`create` and `append` call `GET_LOCK` first. If Collabora holds the lock, the command exits non-zero with `document is open in Collabora; ask the operator to close it`. Do not add a force path or overwrite a document a human has open.

`editor-url` resolves the current Collabora edit URL from discovery at runtime; no revision hash is stored in the repo.
