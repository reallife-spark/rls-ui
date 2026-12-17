# ADR 0009: ARM-native Collabora office bridge

- Status: Accepted
- Date: 2026-11-22
- Supersedes: [0008](0008-genoffice-human-ai-office-bridge.md)

## Context

ADR 0008 delivered a working office bridge with GenOffice on an x86_64 host. GenOffice's Linux builds are x86_64 only, while `agx64` — the node that owns the cockpit's runtime — is aarch64. Keeping that bridge means keeping an x86 helper host, an Xvfb/fluxbox/x11vnc/websockify/noVNC desktop, a networked MCP server and a mode-`0600` bearer token installed on every machine that runs the OpenCode CLI. The available ARM path is Collabora CODE plus a small WOPI host; the spike on 2026-11-22 proved it works on `agx64`.

Spike evidence:

| Criterion | Result |
|---|---|
| `collabora/code:latest-arm64` pulls and runs natively | `Architecture: arm64`, container healthy |
| Discovery / health endpoints | `/hosting/discovery` (external-http), `/hosting/capabilities`, WOPI `/health` |
| Minimal WOPI host serves DOCX; Collabora renders it | CheckFileInfo + GetFile → 5 words, 33 characters rendered |
| Lock accepted, edit mode (not read-only) | `X-WOPI-Override: LOCK` → 200; two sessions both in edit mode |
| Edit → `PutFile` → bytes on disk change | `Action_Paste` + `Action_Save` → hash changed, edited text in OOXML |
| Two sessions on the same document | both opened in edit mode; a second session reflected prior edits without reload |

Implementation findings from the spike:

- Collabora 26.04 sends `X-WOPI-Override: LOCK` (not `X-WOPI-Operation`) for file-level lock operations; the bridge must accept both.
- `extra_params=--o:ssl.enable=false --o:ssl.termination=false` is required for plain-HTTP discovery without a reverse proxy.
- `aliasgroup1` must allowlist the host-reachable WOPI URL passed as `WOPISrc`, not only the internal compose name. Deploying with `http://wopi:8090` alone made Collabora show a blank editor (no canvas); adding `RLS_WOPI_PUBLIC_URL` to `aliasgroup1` fixed it. The internal name stays as a second alias.
- `PostMessageOrigin` in CheckFileInfo is needed for the editor's postMessage API.
- Collabora writes files as root inside the bind mount; the bridge must preserve host ownership on save.
- Collabora does not send `Access-Control-Allow-Origin` on `/hosting/discovery`, so a browser on the cockpit origin cannot read it directly. The WOPI host exposes a CORS-enabled `/hosting/discovery` proxy that fetches Collabora internally and forwards the public `Host`, so discovery is still resolved at runtime and no revision hash is stored.
- Headless Chromium's DOM status bar is stale, so a strict single-run "B updates the instant A types" assertion could not be captured. A manual two-browser check is required before release.

## Decision

- Run `collabora/code:latest-arm64` natively on `agx64` with `aliasgroup1` covering both the host-reachable WOPI URL and `http://wopi:8090`, plus `--o:ssl.enable=false --o:ssl.termination=false`. Discovery must report an `http` `urlsrc`; no browser revision hash is hardcoded. Collabora 26.04 publishes `editnew`, not `edit`, for docx — the resolver accepts either.
- Run a minimal stdlib Python WOPI host beside it: CheckFileInfo, GetFile, PutFile and LOCK/REFRESH_LOCK/UNLOCK/GET_LOCK, accepting both `X-WOPI-Operation` and `X-WOPI-Override`, with a CORS-enabled `/manifest.json`.
- Use `access_token=rls-local` as a fixed, non-secret WOPI protocol parameter. There is no auth layer, no token file and no bearer secret; the security boundary is a private-interface bind plus the LAN firewall.
- The browser and the agent pass the host-reachable WOPI URL as `WOPISrc`; the WOPI host itself reaches Collabora through the internal compose name for discovery. Only the discovery proxy uses an internal address — document URLs are host-reachable and are allowlisted in `aliasgroup1`.
- The operator and human collaborators edit live in the iframe. The OpenCode agent reads and writes the same files at file level through the new `rls-doc` CLI, not as a live cursor. `rls-doc` refuses to write while Collabora holds the document's WOPI lock.
- Keep the `vm` workspace id and `vm` view id for compatibility; the view renders the Collabora editor and only its visible labels change to "Office".
- Put all endpoint addresses in `config/office.json`, overridable at runtime through the existing `rls-ui:config` localStorage key. No source file contains a hardcoded host, port or browser revision.

## Consequences

- An operator and human collaborators share live cursors in a real office editor; the agent still produces real OOXML on the same files.
- There is no credential to install and no x86 host to maintain. The old token file can be deleted after cutover.
- Agent writes are lock-guarded: if a human has the document open, the agent reports the lock instead of clobbering unsaved edits.
- A manual two-browser live-sync check is a release gate because the headless DOM counter could not prove it.
- The `vm` workspace name no longer describes its content; docs and visible labels are updated to "Office" while the config tree stays stable.
