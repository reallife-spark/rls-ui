#!/usr/bin/env bash
# Gated F10 smoke: exercise the collaboration + desktop HTTP surface on a
# private-bind daemon. Skips clearly when Docker is unavailable on the host.
set -euo pipefail

cd "$(dirname "$0")/.."

BIN="${SMOKE_DAEMON_BIN:-/tmp/opencode/rls-daemon}"
LOG="${SMOKE_DAEMON_LOG:-/tmp/opencode/rls-daemon-desktop-smoke.log}"
ADDR="${SMOKE_DAEMON_ADDR:-127.0.0.1:8788}"
CONFIG="${SMOKE_DESKTOP_CONFIG:-config/daemon.desktop-smoke.json}"
ACTIVITY="/tmp/opencode/rls-desktop-smoke-activity.jsonl"
SNAPSHOTS="/tmp/opencode/rls-desktop-smoke-snapshots"

if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "smoke:desktop SKIP — Docker is unavailable on this host; desktop sandboxes need raxxar with Docker"
  exit 0
fi

(cd server && CGO_ENABLED=0 go build -trimpath -o "$BIN" .)
rm -f "$ACTIVITY"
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
  if curl -fsS "$health" >/dev/null 2>&1; then ready=1; break; fi
  sleep 0.1
done
if [ "$ready" -ne 1 ]; then
  echo "daemon did not become ready; see $LOG" >&2
  exit 1
fi

fail=0
check() {
  if [ "$1" -eq 0 ]; then echo "  ok  $2"; else echo "FAIL  $2" >&2; fail=1; fi
}

health_body="$(curl -fsS "$health")"
case "$health_body" in
  *collaboration*) check 0 "health negotiates collaboration capability" ;;
  *) check 1 "health negotiates collaboration capability" ;;
esac
case "$health_body" in
  *desktop*) check 0 "health negotiates desktop capability" ;;
  *) check 1 "health negotiates desktop capability" ;;
esac

seats="$(curl -fsS "http://$ADDR/api/collaboration/seats?document=welcome.docx&session=s-smoke")"
human_token="$(printf '%s' "$seats" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next(s["token"] for s in d["seats"] if s["kind"]=="human"))')"
ai_token="$(printf '%s' "$seats" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next(s["token"] for s in d["seats"] if s["kind"]=="ai"))')"
if [ "$human_token" != "$ai_token" ] && [ -n "$human_token" ] && [ -n "$ai_token" ]; then
  check 0 "seats carry distinct per-seat tokens"
else
  check 1 "seats carry distinct per-seat tokens"
fi

sandboxes="$(curl -fsS "http://$ADDR/api/desktop/sandboxes")"
case "$sandboxes" in
  *'"id":"desk-1"'*) check 0 "desktop seat pool starts a sandbox" ;;
  *) check 1 "desktop seat pool starts a sandbox" ;;
esac

ai_input="$(curl -fsS -X POST -H 'content-type: application/json' \
  -d '{"driver":"ai","action":{"type":"key","key":"Enter"}}' \
  "http://$ADDR/api/desktop/desk-1/input")"
case "$ai_input" in
  *'"ok":true'*) check 0 "AI visual input is accepted" ;;
  *) check 1 "AI visual input is accepted" ;;
esac

human_input="$(curl -fsS -X POST -H 'content-type: application/json' \
  -d '{"driver":"human","action":{"type":"takeover"}}' \
  "http://$ADDR/api/desktop/desk-1/input")"
case "$human_input" in
  *'"ok":true'*) check 0 "human takeover input is accepted" ;;
  *) check 1 "human takeover input is accepted" ;;
esac

activity="$(curl -fsS "http://$ADDR/api/activity?limit=10")"
case "$activity" in
  *'"kind":"sandbox"'*) check 0 "ledger records sandbox attribution" ;;
  *) check 1 "ledger records sandbox attribution" ;;
esac
case "$activity" in
  *'"kind":"human"'*) check 0 "ledger records the human actor" ;;
  *) check 1 "ledger records the human actor" ;;
esac

# A human release must hand driving back; without it the AI is locked out.
release="$(curl -fsS -X POST -H 'content-type: application/json' \
  -d '{"driver":"human","action":{"type":"release"}}' \
  "http://$ADDR/api/desktop/desk-1/input")"
case "$release" in
  *'"driver":null'*) check 0 "release clears the human driver" ;;
  *) check 1 "release clears the human driver" ;;
esac
reacquired="$(curl -fsS -X POST -H 'content-type: application/json' \
  -d '{"driver":"ai","action":{"type":"key","key":"a"}}' \
  "http://$ADDR/api/desktop/desk-1/input")"
case "$reacquired" in
  *'"driver":"ai"'*) check 0 "AI reacquires driving after release" ;;
  *) check 1 "AI reacquires driving after release" ;;
esac

# A named snapshot is recorded in the configured shared directory.
mkdir -p "$SNAPSHOTS"
snapshot="$(curl -fsS -X POST -H 'content-type: application/json' \
  -d '{"name":"smoke-before"}' "http://$ADDR/api/desktop/desk-1/snapshot")"
case "$snapshot" in
  *'"ok":true'*) check 0 "named snapshot is accepted" ;;
  *) check 1 "named snapshot is accepted" ;;
esac
if [ -f "$SNAPSHOTS/smoke-before.json" ]; then
  check 0 "snapshot record lands in the shared directory"
else
  check 1 "snapshot record lands in the shared directory"
fi
restored="$(curl -fsS -X POST -H 'content-type: application/json' \
  -d '{"name":"smoke-before"}' "http://$ADDR/api/desktop/desk-1/restore")"
case "$restored" in
  *'"ok":true'*) check 0 "named snapshot can be restored" ;;
  *) check 1 "named snapshot can be restored" ;;
esac

# Detach must stop the runtime and drop the seat from the sandbox list.
detach="$(curl -fsS -X POST "http://$ADDR/api/desktop/desk-1/detach")"
case "$detach" in
  *'"ok":true'*) check 0 "detach is accepted" ;;
  *) check 1 "detach is accepted" ;;
esac
after_detach="$(curl -fsS "http://$ADDR/api/activity?limit=20")"
case "$after_detach" in
  *'"action":"detach"'*) check 0 "ledger records the detach" ;;
  *) check 1 "ledger records the detach" ;;
esac

if [ "$fail" -ne 0 ]; then
  echo "smoke:desktop FAILED; see $LOG" >&2
  exit 1
fi
# Browser half: prove the real noVNC canvas mounts through the proxy, the
# driver indicator and release control render, and "show me" enters visual mode.
npm run build >/dev/null
RLS_DAEMON_URL="http://$ADDR" npm run smoke -- --daemon --desktop

echo "smoke:desktop passed"
