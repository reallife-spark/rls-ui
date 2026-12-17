#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PATH:/usr/local/go/bin"

BIN="${SMOKE_AUTH_BIN:-/tmp/opencode/rls-auth-daemon}"
ADDR="${SMOKE_AUTH_ADDR:-127.0.0.1:8798}"
TMP="${SMOKE_AUTH_TMP:-/tmp/opencode/rls-auth-smoke}"
ADMIN_PW="${SMOKE_AUTH_PASSWORD:-smoke-admin-pass-12345}"

rm -rf "$TMP"; mkdir -p "$TMP"
cat > "$TMP/daemon.json" <<JSON
{
  "repos": [{ "id": "home", "label": "Owner Home", "root": "/mnt/knowledge/home" }],
  "auth": {
    "mode": "local",
    "dbPath": "$TMP/rls-ui.db",
    "usersRoot": "$TMP/users",
    "templateRoot": "/mnt/knowledge/vault_templete",
    "adminWorkspaceRoot": "/mnt/knowledge/home",
    "cookieSecure": false,
    "trustedOrigin": "http://127.0.0.1:4173",
    "sessionTtlHours": 24
  }
}
JSON
(cd server && CGO_ENABLED=0 go build -trimpath -o "$BIN" .)
RLS_ADMIN_PASSWORD="$ADMIN_PW" "$BIN" -config "$TMP/daemon.json" -bootstrap-admin -admin-username owner >/dev/null 2>&1
"$BIN" -addr "$ADDR" -config "$TMP/daemon.json" >"$TMP/daemon.log" 2>&1 &
pid=$!
cleanup() { kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
for _ in $(seq 1 50); do curl -fsS "http://$ADDR/health" >/dev/null 2>&1 && break; sleep 0.1; done
RLS_DAEMON_URL="http://$ADDR" RLS_AUTH_PASSWORD="$ADMIN_PW" \
  npm run smoke -- --auth
