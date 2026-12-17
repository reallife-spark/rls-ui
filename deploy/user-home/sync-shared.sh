#!/usr/bin/env bash
# Refresh the shared user-Home template, overlay and skill catalog on vmfarm.
# Run from a Home checkout on raxxar. Does not touch existing user Homs.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
HOST="${RLS_USER_HOST:-raxxaramd-wg}"
TEMPLATE="${RLS_TEMPLATE:-/mnt/knowledge/vault_templete}"
HOME_REPO="${RLS_HOME_REPO:-/mnt/knowledge/home}"
SHARED="/srv/rls-ui/shared"
STAGE="${TMPDIR:-/tmp}/rls-user-home-overlay"

rm -rf "$STAGE"
mkdir -p "$STAGE/.opencode"
cp -a "$HOME_REPO/bin" "$STAGE/bin"
cp -a "$HOME_REPO/home_cli" "$STAGE/home_cli"
cp -a "$ROOT/overlay/.opencode/opencode.jsonc" "$STAGE/.opencode/opencode.jsonc"

ssh "$HOST" "sudo -n install -d -m 0755 $SHARED"
rsync -az --delete --rsync-path="sudo rsync" "$TEMPLATE/" "$HOST:$SHARED/vault_templete/"
rsync -az --delete --rsync-path="sudo rsync" "$STAGE/" "$HOST:$SHARED/user-home-overlay/"
rsync -az --delete --rsync-path="sudo rsync" "$HOME_REPO/05_Knowledge/skills/" "$HOST:$SHARED/skills/"
rsync -az --rsync-path="sudo rsync" "$ROOT/provision-user.sh" "$HOST:/usr/local/bin/rls-provision-user"
ssh "$HOST" "sudo -n chmod 0755 /usr/local/bin/rls-provision-user"
echo "shared user-home assets synced to $HOST:$SHARED"
