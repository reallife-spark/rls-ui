# Host exposure for the loopback daemon

`rls-daemon`, its OpenCode UI proxy and the WOPI loopback views all bind
`127.0.0.1`. Two consumers live off-host:

- nginx on `megasrv` proxies `https://real-life.dev/ui/daemon/` and
  `/ui/wopi/` over the WireGuard link to `10.66.0.4`.
- the mobile app reaches the daemon over Tailscale at `100.65.19.51`.

`rls-daemon-expose.py` forwards both interfaces, plus the OpenCode UI proxy and
the vault WOPI view:

| Listen | Target | Consumer |
|---|---|---|
| `100.65.19.51:8787` | `127.0.0.1:8787` | mobile over Tailscale |
| `10.66.0.4:8787` | `127.0.0.1:8787` | nginx `/ui/daemon/` |
| `10.66.0.4:8789` | `127.0.0.1:8788` | OpenCode UI origin (dedicated hostname) |
| `10.66.0.4:8090` | `127.0.0.1:8090` | nginx `/ui/wopi/` |
| `10.66.0.4:8092` | `127.0.0.1:8092` | Collabora's WOPISrc fetch |

Port 8788 is deliberately not used on the host interface: an existing nginx
vhost already owns `10.66.0.4:8788`, so the UI proxy is published on 8789.

## Install

```bash
sudo install -m 0755 deploy/host/rls-daemon-expose.py /usr/local/bin/rls-daemon-expose.py
sudo systemctl restart rls-daemon-expose
```

Nothing here listens on a public interface; keep the host firewall closed.

## OpenCode UI origin

The OpenCode server UI assumes it owns its origin root (absolute assets, router,
Workbox service worker), so it cannot be mounted under `/ui/`. It runs on its own
origin: **`https://real-life.dev:8443/`**. A separate port is a distinct origin
and the existing certificate is hostname-based, so no DNS record or second
certificate is needed.

`deploy/host/opencode-vhost.nginx` is the live server block:

- proxied to `10.66.0.4:8789` (the daemon's loopback UI proxy over WireGuard)
- **no** `X-Frame-Options` — the site-wide `add_header ... always` would block the frame
- `Content-Security-Policy: frame-ancestors https://real-life.dev`
- `proxy_buffering off` so `/api/event` (SSE) stays live
- gated by the cockpit's app session inside the daemon (`sessionAdminGate`): the
  `rls_session` cookie must resolve to an active admin, and anonymous requests
  get `401` without a `WWW-Authenticate` challenge. There is no nginx Basic
  auth, so the cockpit login is the only login; the service worker is covered
  by the same session cookie.

A rejected frame is a normal case (an expired cookie, a second profile, a phone
that never signed in), so the gate answers it in the caller's language:

- a framed or top-level navigation gets a small `text/html` page (`no-store`)
  that says the view rides the cockpit session and links to `/ui/`
  (`target="_top"`); it asks for nothing and sets no `WWW-Authenticate`
- the page postMessages `rls-auth-required` to `opencode.uiUrl`'s cockpit
  origin; the cockpit marks the frame unloaded, shows "needs a cockpit
  sign-in", and reloads the cockpit on click
- assets and API calls keep the 36-byte `{"error":"authentication required"}`
  JSON, so a rejected page never renders JSON in the pane
- every rejected navigation is logged with its reason (`no session cookie`,
  `unknown or expired session`, `session lookup failed`, `user not active`) and
  the path, user agent and referer — never the cookie value

```bash
sudo journalctl -u rls-daemon -n 20 | grep 'gate rejected'
# opencode ui gate rejected navigation GET /: no session cookie (cookie=false ua="Mozilla/5.0 ..." referer="https://real-life.dev/")
```

If that log shows `cookie=false` for a browser that is signed in at `/ui`, the
browser is withholding `rls_session` and the remaining fix is the ticket
bootstrap recorded in ADR 0021; when `cookie=true`, the cookie is stale and a
cockpit reload is the fix.

The daemon advertises two addresses from `/health`: `opencodeUiUrl` (loopback
proxy, used by a local page) and `opencodeUiPublicUrl` (from `opencode.uiUrl`,
used by any non-loopback page). Config:

```json
"opencode": { "baseUrl": "http://127.0.0.1:4096", "uiProxyAddr": "127.0.0.1:8788", "uiUrl": "https://real-life.dev:8443/" }
```

`ufw allow 8443/tcp` is the only firewall change.

## Unified identity: the service fan-out

`auth.mode=local` is the identity provider. Creating a user in the console (or with
`POST /api/admin/users`) provisions every service in one request and records the outcome
in `user_services`: `ui` (account), `host` (OS account, NFS Home, SSH key on vmfarm),
`gitea` (forge account with the **same username and password**), and the on-demand
services (`opencode` sandbox, `office` token, `vm` clone) plus the `files`/`terminal`
surface flags. ADR 0030 has the full table.

A step that fails marks that service `degraded` with its error; it never rolls the
account back. Retry it with
`POST /api/admin/users/{id}/services/{service}/retry` or the Retry button in the console.

Two root-only files back it:

```bash
sudo install -m 0600 /dev/null /etc/rls-ui/service.key   # generated on first start if absent
sudo -n bash -c 'umask 077; gitea-cred gitea_token > /etc/rls-ui/gitea.token'
```

`/etc/rls-ui/service.key` seals the per-service credentials (AES-256-GCM).
`/etc/rls-ui/gitea.token` is the forge admin token, referenced by
`auth.gitea.tokenFile`; never put it in `daemon.json` or the repo.

```json
"auth": {
  "mode": "local",
  "serviceKeyPath": "/etc/rls-ui/service.key",
  "gitea": { "apiUrl": "http://10.66.0.3:10009", "tokenFile": "/etc/rls-ui/gitea.token", "teamIds": [] }
}
```

```bash
# one user, all services; the response carries the matrix and any warnings
curl -sS -H "X-RLS-Token: $SESSION" -H 'Content-Type: application/json' \
  -d '{"username":"alice","displayName":"Alice","email":"alice@example.org"}' \
  https://real-life.dev/ui/daemon/api/admin/users | jq '.services[] | {service,status,detail}'
```

Per-service flags (`none`, `read`, `write`, `admin`, `own`, `host`, `on`, `off`) gate
request paths; `none`/`off` answers `403 {"code":"service_disabled"}`. The password is a
single credential: a self-service change or an admin reset also rotates the forge password
through the vault.

The live forge check is opt-in and leaves nothing behind:

```bash
RLS_GITEA_LIVE_URL=http://10.66.0.3:10009 RLS_GITEA_LIVE_TOKEN="$(gitea-cred gitea_token)" \
  go test ./server -run TestGiteaLive -v
```

## Forge SSO through the cockpit session

The forge web UI at `https://real-life.dev/gitea/` no longer asks for a Gitea password.
megasrv asks the daemon who owns the `rls_session` cookie and injects the answer as
`X-WEBAUTH-USER`; Gitea trusts that header (ADR 0030).

```nginx
# megasrv: /etc/nginx/sites-available/real-life-dev
location = /_rls/whoami {
    internal;
    proxy_pass http://10.66.0.4:8787/api/auth/whoami;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location @rls_login { return 302 /ui/; }

location ~ ^/gitea($|/) {
    client_max_body_size 512M;
    auth_request /_rls/whoami;
    auth_request_set $rls_forge_user $upstream_http_x_rls_forge_user;
    error_page 401 403 = @rls_login;
    rewrite ^ $request_uri;
    rewrite ^/(gitea($|/))?(.*) /$3 break;
    proxy_pass http://10.66.0.3:10009$uri;
    proxy_http_version 1.1;
    proxy_set_header Connection $http_connection;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-WEBAUTH-USER $rls_forge_user;   # always override
}

# keep the container registry independent and never forward a client identity
location ~ ^/v2($|/) { ...same proxy...; proxy_set_header X-WEBAUTH-USER ""; }
```

Gitea side (`/opt/stacks/gitea/docker-compose.yml` on vmfarm):

```yaml
ports:
  - "10.66.0.3:10009:3000"      # WireGuard only: the header must not be reachable from the LAN
environment:
  GITEA__service__ENABLE_REVERSE_PROXY_AUTHENTICATION: "true"
  GITEA__service__ENABLE_REVERSE_PROXY_AUTO_REGISTRATION: "false"
  GITEA__security__REVERSE_PROXY_AUTHENTICATION_USER: "X-WEBAUTH-USER"
  GITEA__security__REVERSE_PROXY_TRUSTED_PROXIES: "10.66.0.1"
  GITEA__security__REVERSE_PROXY_LIMIT: "1"
```

`REVERSE_PROXY_TRUSTED_PROXIES` only governs `X-Forwarded-For`; Gitea does **not**
source-filter the auth header, so binding the listener to WireGuard is the security
boundary, not the setting.

Daemon config maps a cockpit name to an existing forge account when they differ:

```json
"auth": { "gitea": { "apiUrl": "http://10.66.0.3:10009", "tokenFile": "/etc/rls-ui/gitea.token", "userMap": { "owner": "reallife-spark" } } }
```

The phone proxy at `10.66.0.4:8788` no longer injects a static token: the app sends its
own cockpit session as `X-RLS-Token`, and an anonymous request is `401`. The retired token
was admin-scoped read access, so nothing replaces it except a real login.

The terminal inside the phone WebView cannot set a handshake header, so it uses
`POST /api/auth/ws-ticket` (session-protected) and `?ticket=` on `/ws/pty`. The ticket is
single-use, expires in 45 seconds and is only accepted on `/ws/` paths.

Verification (no browser needed):

```bash
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://real-life.dev/gitea/          # 302 -> /ui/
curl -sS -H "Cookie: rls_session=$SESSION" https://real-life.dev/gitea/ | grep -c reallife-spark  # signed in
curl -sS http://10.66.0.3:10009/api/v1/version                                                    # {"version":"28.1.0"}
curl -sS -o /dev/null -w '%{http_code}\n' http://192.168.178.135:10009/                          # 000, LAN closed
```

Git and the forge tooling use `http://10.66.0.3:10009/`; every repo remote and the
credential helper were migrated on 2026-12-10.

## Compute runs on vmfarm

Everything per-user runs on the user host, never on the daemon host:

| workload | where | how |
|---|---|---|
| OS account, Home, VM (libvirt) | vmfarm | `rls-provision-user`, `virsh` over SSH |
| Docker sandboxes / agent containers | vmfarm | `RLS_DOCKER=/usr/local/bin/rls-docker-vmfarm` |
| Desktop sandbox (noVNC) | vmfarm | Docker over the wrapper, VNC published on `10.66.0.3` |

`deploy/host/rls-docker-vmfarm` is the wrapper the daemon uses as `RLS_DOCKER`; it runs
the docker CLI on vmfarm over the provisioning key and quotes every argument for the
remote shell. Install it and set the drop-in:

```bash
sudo install -m 0755 deploy/host/rls-docker-vmfarm /usr/local/bin/rls-docker-vmfarm
sudo mkdir -p /etc/systemd/system/rls-daemon.service.d
sudo tee /etc/systemd/system/rls-daemon.service.d/docker-remote.conf >/dev/null <<'EOF'
[Service]
Environment="RLS_DOCKER=/usr/local/bin/rls-docker-vmfarm"
EOF
sudo systemctl daemon-reload && sudo systemctl restart rls-daemon
```

`desktop.json` therefore names the publish/dial host instead of loopback:

```json
{ "runtime": "docker", "publishHost": "10.66.0.3", "dialHost": "10.66.0.3" }
```

The images are built natively on vmfarm from the Dockerfiles here (the daemon host is
arm64 and vmfarm is amd64, so an image built on raxxar exits with an exec-format error):

```bash
# on vmfarm, from a directory holding the binary next to the Dockerfile
sudo docker build -t rls-ui/opencode:2.5.1 -f opencode-image.Dockerfile .
sudo docker build -t rls-ui/desktop:latest -f desktop-image.Dockerfile .
```

A cached sandbox whose port stops answering is recreated on the next connect
(`sandboxAlive`), so a crashed container heals without a daemon restart.

## Per-user OpenCode

`opencode.runtime = "host"` (default) gives every user their own agent on the user host.
The daemon starts it on the first proxied request, as that OS account, in their Home:

```bash
# on the user host, as the user
OPENCODE_SERVER_PASSWORD=<per-user, sealed in the vault> \
  opencode serve --hostname 0.0.0.0 --port 4200   # 4200-4299 pool
```

- the binary is `/usr/local/bin/opencode` on the user host (x86_64 build, installed
  2026-12-10 from the v2.5.1 release);
- the port is recorded on `vm_targets` and reused while the process answers;
- the daemon injects `Authorization: Basic opencode:<password>` on the hop, for both
  `/opencode/api/*` and the `:8443` Desktop UI;
- an `opencode` flag of `none` disables the surface; the admin keeps the configured
  instance;
- the matrix shows `opencode ready — host instance on <port>` once started.

`opencode.runtime = "sandbox"` keeps the Docker Sandboxes provider; it needs a Docker
sign-in (`sbx login`) that the cluster does not have yet.

## Deployed Desktop (Collabora through `/ui/`)

The authenticated cockpit's `/ui/office/` and `/ui/wopi/` paths are served by
megasrv nginx. The current wiring points both at the same Collabora/WOPI pair:

| VPS location | Upstream | Purpose |
|---|---|---|
| `/ui/office/hosting/discovery` | `10.66.0.4:8090` | discovery, rewritten to `https://real-life.dev/ui/office` |
| `/ui/office/` | `10.66.0.4:9983` | editor assets and websocket (`→ 127.0.0.1:9982`) |
| `/ui/wopi/` | `10.66.0.4:8090` | admin-only manifest and CheckFileInfo/GetFile; nginx `auth_request` gates on the admin session via `/api/auth/admin`, never Basic auth |

The `/ui/wopi/` location must not include `rls-ui-auth.conf`: the WOPI host has no
auth layer of its own, and a browser Basic-auth prompt on a cockpit fetch appears as a
second password dialog whose Cancel lets the shell continue. Gate it with
`auth_request /_rls/admin` (proxy to daemon `/api/auth/admin`) so anonymous requests get
401 JSON without `WWW-Authenticate` and non-admin accounts get 403.

Requirements that are easy to miss:

- the raxxar `10.66.0.4:9983` vhost must allow the VPS origin `10.66.0.1`
  (the phone-only allow list does not include it);
- the rooted WOPI service (`rls-wopi.service`, `/etc/rls-ui/wopi.env`) must set
  `RLS_COLLABORA_INTERNAL_URL=http://127.0.0.1:9982` so discovery and the editor
  come from the same Collabora build;
- the local Collabora `aliasgroup1` must include the WOPISrc origin
  (`http://10.66.0.4:8090`), otherwise the document stays blank because
  CheckFileInfo is refused;
- `config/office.json` `wopiServerBase` must match that same rooted origin, not
  the home-only Docker WOPI on 8092.

Verify without a browser: discovery returns a `real-life.dev/ui/office` urlsrc,
`curl` from the Collabora network namespace to
`http://10.66.0.4:8090/wopi/files/<id>?access_token=...` returns 200, and the
VPS can fetch `http://10.66.0.4:9983/browser/<hash>/cool.html`.
