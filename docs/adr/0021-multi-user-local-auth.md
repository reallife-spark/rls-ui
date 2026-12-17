# ADR 0021: Local multi-user auth and per-user Home provisioning

- Status: Accepted (implementation in progress)
- Date: 2026-11-30
- Supersedes for hosted mode: the no-auth posture in ADR 0010 and ADR 0019.
- Preserves: the loopback no-auth mode, the private-bind discipline for local use, and the existing single-user repo registry.

## Context

The cockpit was built as a single-user, local tool: the Go daemon binds loopback and treats the private network as the boundary, and ADR 0019 records that the WOPI seat token is not authentication. The owner wants to log in as an admin, add users, and give each user a separate basic Home repo with the full numbered spine, without adopting Gitea/OIDC or public exposure.

That is a security-posture change, not a UI feature. A shared daemon needs authentication, authorization, per-user workspace resolution and a clear trust boundary.

## Decision

1. **Two auth modes.** `auth.mode=none` remains the default for the existing loopback daemon. `auth.mode=local` enables the shared, authenticated instance. The mode is read from the daemon config; `auth.mode=local` requires a private bind and never enables itself silently.
2. **Local accounts only.** Users and admins are local rls-ui accounts. No Gitea, OIDC or SparkNet IdP is required. Password hashes use PBKDF2-HMAC-SHA256 with a per-user 16-byte salt and 600,000 iterations (Go standard library). A future ADR may add OIDC; it is not in this phase.
3. **SQLite state.** `users`, `sessions` and `audit_events` live in a SQLite database under the daemon state directory. Session tokens and CSRF tokens are stored as SHA-256 hashes; raw tokens exist only in cookies. The DB is 0600 in a 0700 directory.
4. **Sessions and CSRF.** Login creates an HttpOnly `rls_session` cookie and a readable `rls_csrf` cookie; unsafe requests require the double-submit `X-CSRF-Token` header and an allowed `Origin`. Sessions have an absolute TTL and are deleted on logout, password reset, disable and archive. Login attempts are rate-limited per username and IP.
5. **Admin bootstrap.** The first admin is created with `rls-daemon -bootstrap-admin` and a one-time password. No default account or password ships. The admin must change the password on first login. Admins can create, disable/enable, reset and archive users; they cannot disable or archive themselves.
6. **Admin workspace.** The admin account maps to the existing `/mnt/knowledge/home` and its existing repo registry. The admin's current cockpit is unchanged.
7. **Per-user Home.** Each user gets `/srv/rls-ui/users/<slug>/home`, rendered from `vault_templete` at the full-spine tier, with `repos/`, `state/`, `remotes/home.git` and a self-contained `.githooks/pre-push` that runs `./scripts/check.sh`. The Home is a local git repository with a local bare origin; no Gitea remote is created in this phase.
8. **Per-user scoping.** Every request resolves `session -> user -> workspace`. Repo registry, tree, graph, Studio files and PTY cwd are scoped to that workspace. The admin uses the existing global repo registry; a regular user sees only their Home. OpenCode, Office, desktop, collaboration and telemetry remain admin-only until per-user processes/document roots exist.
9. **Trusted-team boundary.** This phase uses logical isolation inside one daemon. A user with terminal access runs as the daemon's service user and can reach the host and other workspaces on disk. That is acceptable only for the owner and a small trusted team. Per-user containers or OS accounts are the gate before untrusted users.
10. **Private hosting.** The shared daemon binds a VPN/LAN address behind TLS and a private hostname. The public `https://real-life.dev/ui/` static site is not wired to this daemon. `RLS_COOKIE_SECURE=0` exists only for local HTTP development.

## Consequences

- The existing no-auth local mode continues to work; `npm run check`, the offline smoke and the loopback daemon are unchanged when `auth.mode=none`.
- The hosted mode needs a service user with read/write access to `/mnt/knowledge/home` (admin) and `/srv/rls-ui/users` (users). That permission set is broader than a per-user deployment; logical isolation is the accepted tradeoff for the trusted-team phase.
- A user's first login is gated on changing the temporary password.
- OpenCode follows in a later phase as one process per user; until then regular users get the file explorer, graph, Studio and terminal but not the live agent.
- Admin-created users do not get a Gitea account or remote. They can add local child repos under `repos/`; attaching a forge is a later decision.
- The audit table records login and account lifecycle events, not file contents.

## Alternatives considered

- **Gitea OAuth2 or SparkNet OIDC.** Rejected for this phase: the owner chose local accounts and local-only Home repos. It remains a clean later option.
- **One shared OpenCode server.** Rejected: its session and file scope would cross users.
- **Per-user containers immediately.** Rejected for the trusted-team first release; it remains the required boundary for untrusted users.
- **Public HTTPS with auth.** Rejected: the owner chose VPN/LAN, and the public static site stays separate.

## Verification

- Go tests cover password hashing, session lifecycle, login/CSRF, admin user creation and Home provisioning.
- A two-user manual check proves each user sees only their Home, the admin sees the existing Home, and a regular user gets 403 on admin routes.
- `npm run check` and the existing 53-check smoke pass with `auth.mode=none`.
- The hosted instance is verified over the private origin with secure cookies.

## Amendment 2026-12-09 — hosted vmfarm Home and Docker Sandboxes

The owner chose public login at `https://real-life.dev/ui` and a real host shell
per user. The first implementation phase therefore changes the provisioning and
shell model:

- **User host is vmfarm.** Each user gets a Unix account, a Home repo at
  `/srv/rls-ui/users/<slug>/home`, key-only SSH, and membership in `kvm`. The
  daemon on raxxar mounts the users root over NFS for Files/Graph/Studio; the
  Home is local to `sbx` and VM workspaces, avoiding Docker's warning about
  network-mounted sandbox workspaces.
- **Passwords and keys are server-generated.** The admin no longer types a
  temporary password. User creation returns a one-time app password and a
  per-user SSH private key exactly once; the key is stored root-only at
  `/var/lib/rls-ui/keys/<slug>` for the web terminal and `sbx` bridge.
- **Docker Sandboxes use `sbx`.** `docker-sbx` on vmfarm provides microVMs with
  their own kernel and private Docker daemon. Each user signs in once with
  `sbx login`; the VM menu drives `sbx create/exec/stop/rm/port publish`.
- **Full VMs stay on vmfarm.** On-demand 2 vCPU / 4 GiB / 20 GB thin clones,
  idle stop and snapshot; the Host/VM/Sandbox/VNC targets share one active
  target per user and the terminal re-binds to it.
- **Public deployment replaces basic auth** on `/ui/` and `/ui/daemon/` with the
  app session; `/ui/office` and `/ui/wopi` stay admin-gated until per-user
  Office lands.

`auth.mode=none` and the local-template provisioner remain the default for
loopback development and the existing smoke suite.

### OpenCode target amendment

Regular users' OpenCode Chat is proxied by the daemon to an `opencode serve`
process inside their active `sbx` sandbox (port 4096, published on the vmfarm
WG address from 4200–4299). The server's own Desktop UI proxy stays admin-only;
users use the bespoke Chat tab, which already speaks the same REST/SSE API.

## Implemented 2026-12-09 — final architecture

- **Public login** at `https://real-life.dev/ui`; app sessions protect `/ui/daemon/`.
  `/ui/office/` is public for scoped iframes; `/ui/wopi/` remains basic-auth.
- **User host is vmfarm.** Accounts, Homs, `bin/home`, shared skills, key-only SSH and
  NFS exports live there; raxxar mounts the users root for Files/Studio.
- **Server-generated credentials**: one-time app password plus per-user SSH key, returned
  once; the key is stored root-only for the web terminal and `sbx`.
- **Docker Sandboxes (`sbx`)** are the per-user microVM agent environment; `sbx login` is
  the per-user gate.
- **Full VMs** are cloned from `rls-vm-base.qcow2`; `/usr/local/bin/rls-vm` owns clone,
  NFS Home, VNC, snapshot and stop/delete. The guest `rls-clone-setup` matches the guest
  UID and mounts `/workspace`.
- **Per-user Office** uses `rlsu` scoped tokens and a per-user manifest; users can create
  a DOCX in their Home.
- **Per-user OpenCode Chat** is proxied to `opencode serve` inside the active `sbx` sandbox.
- Gated checks: `npm run smoke:auth` (login → forced change → admin cockpit) plus the
  daemon/opencode/office/desktop smokes.

## Amendment 2026-12-10 — one login: the app session replaces the :8443 Basic auth

The OpenCode Desktop UI lives on its own public origin `https://real-life.dev:8443/`
because it assumes it owns the origin root and cannot be served under `/ui/`. It was
still behind nginx Basic auth (`rls-ui-auth.conf`), so opening `/ui/` raised a second
browser login dialog on top of the cockpit login: the OpenCode pane defaults to the
Desktop tab and frames `:8443`.

- **The Basic-auth prompt is gone.** The `:8443` vhost (`deploy/host/opencode-vhost.nginx`
  and the live `rls-opencode-ui` block) no longer includes `rls-ui-auth.conf` and has no
  `/sw.js` exemption; the service worker fetch now carries the session cookie.
- **The daemon gates the UI proxy instead.** `sessionAdminGate` wraps
  `opencodeUIHandler` in `server/main.go` when `auth.mode=local`: an active admin
  session opens it, a regular user gets `403`, and an anonymous request gets `401`
  **without** `WWW-Authenticate`, so the browser never prompts. A first-login admin who
  must change the password is held at the form.
- **CSRF boundary.** The gate does not require `X-CSRF-Token` because the upstream UI does
  not send it; the `rls_session` cookie is `SameSite=Lax`, `frame-ancestors` is the cockpit
  origin, and the proxy is only framed from the same site.
- **Upstream credential still server-side.** The daemon keeps injecting the OpenCode Basic
  credential over the loopback/WireGuard hop; the browser never holds it.
- **Unaffected:** `auth.mode=none` (loopback dev and smokes) keeps the bare proxy.

### Amendment 2026-12-14 — `/ui/wopi/` rides the admin session

Per-user Office has landed, so the remaining Basic-auth prompt on `/ui/wopi/` is
replaced. That location proxies the legacy shared WOPI admin root, which has no auth
layer of its own; nginx now uses `auth_request` against the daemon's admin-only
`GET /api/auth/admin` check. An anonymous request gets 401 JSON without
`WWW-Authenticate`, a non-admin session gets 403, and only an active admin session
reaches the manifest and legacy file APIs. The cockpit's own login remains the single
browser prompt.

### Addendum 2026-12-10 — a rejected frame explains itself

The first live run of the gate exposed a UX failure, not an auth failure: the gate
answered with JSON, the frame still fired `load`, the pane hid its banner, and a broken
OpenCode pane looked healthy. The gate now distinguishes the caller:

- **Navigations** (`Sec-Fetch-Dest: document|iframe|frame|embed|object`, or a `GET` that
  accepts `text/html`) get a small `text/html` page, `Cache-Control: no-store`, that says
  the view rides the cockpit session and links to `/ui/` with `target="_top"`. It never
  contains a credential input and sets no `WWW-Authenticate`.
- **The page postMessages `rls-auth-required`** to `https://real-life.dev` (the configured
  `trustedOrigin`). The cockpit listens only for that origin and message type, marks the
  frame unloaded, shows "needs a cockpit sign-in", and reloads the cockpit on click.
  Assets and API calls keep the compact `401` JSON.
- **Rejections are logged with a reason** (`no session cookie`, `unknown or expired
  session`, `session lookup failed`, `user not active`) together with the path, user agent
  and referer — navigations only, so a rejected page does not log every asset. Cookie
  values are never logged.
- **Verified:** Chrome 150 sends a `SameSite=Lax` HttpOnly cookie into a same-site iframe
  on another port (`Sec-Fetch-Site: same-site`), so the cookie is not the blocker; a
  document 401 means the request really arrived without it.
- **Deliberately not done:** a ticket bootstrap (`/api/opencode/ticket` redeemed for a
  `:8443` cookie) would survive a browser that withholds the cookie entirely. That is an
  ADR-level change and stays unbuilt until a logged rejection with `cookie=false` proves
  the case.
