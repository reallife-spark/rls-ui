# 0030 — One identity, provisioned everywhere

Date: 2026-12-10
Status: Accepted (phase 1, 2 and Gitea header SSO implemented; per-user OpenCode and the mobile login follow)

## Context

ADR 0021 introduced local multi-user accounts and deliberately deferred the forge:
"Admin-created users do not get a Gitea account or remote." That left one human with
several identities: a cockpit account, an OS/SSH account on vmfarm, an OpenCode Basic
credential, a Gitea account, and — on the phone — a shared static read token. The owner
asked for one login: create a user once, and every service the cockpit uses has that user
with that user's permissions.

Constraints from the owner:

1. Gitea must not show a second login form (header SSO, not "same password twice").
2. OpenCode stays per-user isolated (one instance per user, not a shared workspace).
3. The phone keeps the same username and password, without changing the app's appearance.
4. Permissions are per-service flags, not only a role.
5. The admin console is the place that shows and repairs the fan-out.

## Decision

**rls-ui is the identity provider.** One account row, one password, one session. Every
other service is a brokered identity created during the same admin request.

Sessions reach native clients two ways: the browser keeps the `rls_session` cookie, a
native client presents the same token as `X-RLS-Token` (or `Authorization: Bearer` on a
direct connection). A header credential skips the CSRF double-submit, because a browser
cannot attach it cross-site; the cookie keeps the check.

### Services

| service | created at user creation | credential held by the daemon | permission flag |
|---|---|---|---|
| `ui` | account row + workspace | — | `none`/`write`/`admin` |
| `host` | OS account, NFS Home, SSH key (vmfarm) | SSH private key (sealed) | `none`/`own`/`host` |
| `gitea` | forge account, same username and password, team membership | forge password (sealed) | `none`/`read`/`write`/`admin` |
| `opencode` | on first use: sandbox + `opencode serve` | — (proxied) | `none`/`own` |
| `office` | on demand: scoped WOPI token | — | `none`/`own` |
| `vm` | on demand: libvirt clone | — | `off`/`on` |
| `files` | surface flag | — | `none`/`own` |
| `terminal` | surface flag | — | `none`/`own`/`host` |

State lives in `user_services (user_id, service, external_id, status, permission, detail,
credential, updated_at)` inside the auth database. Status is `ready`, `on-demand`,
`degraded` or `disabled`.

A failing step **does not** roll the account back: that service is marked `degraded` with
its error and can be retried from the console (`POST /api/admin/users/{id}/services/{svc}/retry`),
so a Gitea outage cannot block account creation.

### Secrets

Per-service credentials are sealed with AES-256-GCM under a 32-byte key at
`/etc/rls-ui/service.key` (mode 0600, generated on first start; `auth.serviceKeyPath`
overrides). The Gitea admin token is a separate root-only file (`auth.gitea.tokenFile`,
`/etc/rls-ui/gitea.token`) and never lives in the repo.

### Password is one credential

`POST /api/auth/password` (self-service) and the admin reset both rotate the forge
password through the vault, so the cockpit and the forge stay the same credential. The
forge account is created with `must_change_password: false`, because the cockpit already
forces the first change.

### Disable is a fan-out too

Disabling or archiving a user sets the cockpit status, revokes sessions, prohibits the
forge login (`prohibit_login`) without deleting repositories, and — on vmfarm — locks the
OS shell (`usermod -L -s /usr/sbin/nologin`, then kills that user's processes). Key-only
SSH ignores a locked password hash, which is why the shell is changed as well.

### Permissions are enforced, not cosmetic

`protect` maps a request path to its surface (`/opencode` → `opencode`,
`/api/office` → `office`, `/api/vm` and `/ws/vm` → `vm`, `/ws/pty` → `terminal`,
`/api/files` and `/api/repos` → `files`) and refuses with
`403 {"code":"service_disabled"}` when the flag is `none`/`off`. An admin always passes —
the owner must never be able to lock themselves out of a surface, so an admin flag set to
`none` is ignored. For a regular user `none`/`off` is an explicit decision and denies.

### Gitea SSO (decision: header, not a second form) — implemented

Gitea 28.1.0 runs at `https://real-life.dev/gitea/`. The web UI now rides the cockpit
session end to end:

1. `GET /api/auth/whoami` (session-protected) answers with `X-RLS-User`,
   `X-RLS-Role` and `X-RLS-Forge-User`. The forge name comes from
   `auth.gitea.userMap`, so the existing `reallife-spark` account keeps its repositories
   while the cockpit user is `owner`.
2. megasrv `/gitea/` calls it through an internal `auth_request` location that proxies
   the browser's cookie to the daemon over WireGuard, then injects
   `X-WEBAUTH-USER $upstream_http_x_rls_forge_user`. The header is always overridden,
   never forwarded from the client; `/v2` strips it.
3. A missing or stale session is `302` to `/ui/` (`error_page 401 403 = @rls_login`), so
   there is no second form.
4. Gitea gets `ENABLE_REVERSE_PROXY_AUTHENTICATION=true`, auto-registration off (the
   fan-out pre-creates accounts), `REVERSE_PROXY_AUTHENTICATION_USER=X-WEBAUTH-USER`.

**The header is not source-filtered by Gitea** (`REVERSE_PROXY_TRUSTED_PROXIES` only
governs `X-Forwarded-For`), so the listener is the control: the container publishes
`10.66.0.3:10009` on WireGuard only. The LAN can no longer reach 10009; git and the
tooling use the WireGuard address, the browser uses the authenticated public proxy.

### Mobile (decision: same credentials, unchanged appearance) — app side in ADR 0009 of rls-mobile

The phone keeps its existing connection form. Those fields become the rls-ui login
(`POST /api/auth/login` with `X-RLS-Client: native`, which returns the session token in
the body); the token is stored in SecureStore and sent as `X-RLS-Token` on daemon fetches
and WebSocket handshakes. A real session now takes precedence over the shared phone read
token, so a signed-in app is its own user. The only visible addition is an **Admin** row
at the top of Settings for admins, opening the same users/services panel. The app side is
rls-mobile ADR 0009: a signed-in connection now routes OpenCode through `<daemon>/opencode`,
so the phone also reaches the per-user instance.

### Per-user OpenCode — implemented as a host instance

`opencode.runtime` selects the provider. `host` (the default) starts one
`opencode serve` per user on the user host, as that OS account, with cwd in their Home and
a per-user password sealed in the service vault; the daemon starts it on the first proxied
request, records the port on `vm_targets`, and remembers it in the `opencode` service row
(`ready`, `host instance on 4200`). `sandbox` keeps the Docker Sandboxes path
(`vm_runtime.go`) for when a Docker credential exists; `sbx login` is a Docker sign-in, and
no such credential exists on the cluster yet.

The consequence of the host provider is explicit: the agent runs as the real OS user, so it
has exactly that user's filesystem rights — good for "their permissions as them", weaker
than a microVM against a hostile user. Trusted-team boundary unchanged (ADR 0021 §9).

Both proxies use one resolver in `main.go`: admin → the configured instance with
`OPENCODE_PASSWORD`; user → `ensureUserOpenCode`, which starts the instance if needed.
`opencodeHandlerWithAuth` and `opencodeUIHandlerFor` inject the Basic credential on the
proxied hop, so the browser never holds an instance password. `sessionGate` now accepts any
active session and enforces the `opencode` flag instead of the admin role.

Live: user `alice` (temporary) — `/opencode/api/session` 200 with her own instance,
`/opencode/api/config` reported `/srv/rls-ui/users/alice/.config/opencode`,
`https://real-life.dev:8443/` 200 as alice, matrix `opencode ready`. Cleaned up afterwards.

## Consequences

- `GET /api/admin/users` returns a per-user service matrix. The console lists the users,
  and **Manage permissions** opens one user: account actions, then one row per service with
  a level button per allowed value (`none/read/write/admin`, `none/own`, `off/on`,
  `none/own/host`). Choosing `none`/`off` removes that service for the user; a degraded row
  offers Retry. A legacy user without rows is described from defaults.
- New config keys: `auth.serviceKeyPath`, `auth.gitea {apiUrl, tokenFile|adminToken,
  teamIds}`.
- The static `X-RLS-Phone-Token` read path is **retired** (2026-12-10, after the S24 pass):
  the daemon no longer accepts it, the nginx phone proxy no longer injects it, and the
  systemd drop-in is gone. The phone authenticates with its own session (`X-RLS-Token`);
  the proxy's host/Origin rewrite stays because the daemon still expects a loopback
  origin for unauthenticated local use.
- The Gitea password and the cockpit password are the same credential, so a password
  change must always fan out. Forgetting that would silently desynchronize them.
- `serviceHost` lock needs `sudo -n usermod` on the user host; the provisioner key already
  has that right.

## Amendment 2026-12-11 — an operator can choose a password

`POST /api/admin/users/{id}/set-password` with `{"password": "..."}` (12+ chars) stores a
chosen password, rotates the forge password through the vault and audits `password-set`; it
keeps the user's sessions so the operator is not signed out by their own change.
`reset-password` still generates a random one-time secret and revokes sessions — use that
for a compromised account.
