#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

BIN="${SMOKE_DAEMON_BIN:-/tmp/opencode/rls-daemon}"
LOG="${SMOKE_DAEMON_LOG:-/tmp/opencode/rls-daemon-office-smoke.log}"
STUB_LOG="${SMOKE_OFFICE_LOG:-/tmp/opencode/rls-office-stub.log}"
ADDR="${SMOKE_DAEMON_ADDR:-127.0.0.1:8787}"
CONFIG="${SMOKE_OFFICE_CONFIG:-config/daemon.office-smoke.json}"
EDITOR_URL="${RLS_OFFICE_BASE_URL:-http://127.0.0.1:9981}"
WOPI_URL="${RLS_WOPI_BASE_URL:-http://127.0.0.1:8091}"

(cd server && CGO_ENABLED=0 go build -trimpath -o "$BIN" .)

RLS_OFFICE_BASE_URL="$EDITOR_URL" node scripts/office-stub.mjs >"$STUB_LOG" 2>&1 &
stub_pid=$!
"$BIN" -addr "$ADDR" -config "$CONFIG" >"$LOG" 2>&1 &
pid=$!
cleanup() {
  kill "$pid" 2>/dev/null || true
  kill "$stub_pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  wait "$stub_pid" 2>/dev/null || true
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
if ! curl -fsS "$health" | grep -q '"office"'; then
  echo "daemon did not negotiate the office capability; see $LOG" >&2
  exit 1
fi
for _ in $(seq 1 50); do
  if curl -fsS "${WOPI_URL}/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

RLS_DAEMON_URL="http://$ADDR" \
RLS_OFFICE_BASE_URL="$EDITOR_URL" \
RLS_WOPI_BASE_URL="$WOPI_URL" \
  npm run smoke -- --daemon --collab --office
