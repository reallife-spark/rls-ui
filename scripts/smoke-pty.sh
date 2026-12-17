#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

BIN="${SMOKE_DAEMON_BIN:-/tmp/opencode/rls-daemon}"
LOG="${SMOKE_DAEMON_LOG:-/tmp/opencode/rls-daemon-pty-smoke.log}"
ADDR="${SMOKE_DAEMON_ADDR:-127.0.0.1:8787}"
CONFIG="${SMOKE_DAEMON_CONFIG:-config/daemon.smoke.json}"

(cd server && CGO_ENABLED=0 go build -trimpath -o "$BIN" .)

"$BIN" -addr "$ADDR" -config "$CONFIG" >"$LOG" 2>&1 &
pid=$!
cleanup() {
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
}
trap cleanup EXIT

health="http://$ADDR/health"
ready=0
for _ in $(seq 1 50); do
  if curl -fsS "$health" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.1
done
if [ "$ready" -ne 1 ]; then
  echo "daemon did not become ready; see $LOG" >&2
  exit 1
fi
if ! curl -fsS "$health" | grep -q '"pty"'; then
  echo "daemon did not negotiate the pty capability; see $LOG" >&2
  exit 1
fi

RLS_DAEMON_URL="http://$ADDR" npm run smoke -- --daemon --pty
