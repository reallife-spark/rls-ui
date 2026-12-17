#!/usr/bin/env bash
# Provision one hosted Home on the user host (vmfarm).
# Runs as root. Idempotent only up to the first creation; it refuses to
# overwrite an existing workspace.
set -euo pipefail

usage() {
  echo "usage: $0 --slug NAME --display NAME --pubkey FILE [--template DIR] [--overlay DIR] [--users-root DIR] [--shared-skills DIR] [--nfs-client IP] [--skip-nfs] [--skip-kvm]" >&2
  exit 2
}

slug="" display="" pubkey="" template="/mnt/knowledge/vault_templete" overlay="" users_root="/srv/rls-ui/users" shared_skills="" nfs_client="10.66.0.4" skip_nfs=0 skip_kvm=0
while [ $# -gt 0 ]; do
  case "$1" in
    --slug) slug="$2"; shift 2 ;;
    --display) display="$2"; shift 2 ;;
    --pubkey) pubkey="$2"; shift 2 ;;
    --template) template="$2"; shift 2 ;;
    --overlay) overlay="$2"; shift 2 ;;
    --users-root) users_root="$2"; shift 2 ;;
    --shared-skills) shared_skills="$2"; shift 2 ;;
    --nfs-client) nfs_client="$2"; shift 2 ;;
    --skip-nfs) skip_nfs=1; shift ;;
    --skip-kvm) skip_kvm=1; shift ;;
    *) usage ;;
  esac
done
[ -n "$slug" ] && [ -n "$display" ] && [ -n "$pubkey" ] || usage
[[ "$slug" =~ ^[a-z0-9][a-z0-9_-]{2,31}$ ]] || { echo "invalid slug" >&2; exit 3; }
[ "$(id -u)" = "0" ] || { echo "must run as root" >&2; exit 4; }
[ -d "$template" ] || { echo "template missing: $template" >&2; exit 5; }
[ -f "$pubkey" ] || { echo "pubkey missing: $pubkey" >&2; exit 6; }

install -d -m 0711 "$users_root"
unit="$users_root/$slug"
home="$unit/home"
if id "$slug" >/dev/null 2>&1; then
  echo "user already exists: $slug" >&2
  exit 7
fi
if [ -d "$home" ] && [ -n "$(ls -A "$home" 2>/dev/null)" ]; then
  echo "workspace already exists: $home" >&2
  exit 8
fi

uid=$(useradd --create-home --home-dir "$unit" --shell /bin/bash --user-group "$slug" >/dev/null 2>&1; id -u "$slug")
gid=$(id -g "$slug")
install -d -m 0700 -o "$slug" -g "$slug" "$unit" "$home" "$unit/repos" "$unit/state" "$unit/remotes" "$unit/.worktrees"

# Copy the full-spine template, then the operational overlay.
rsync -a --exclude .git --exclude node_modules --exclude dist --exclude .worktrees --exclude __pycache__ "$template/" "$home/"
if [ -n "$overlay" ] && [ -d "$overlay" ]; then
  rsync -a "$overlay/" "$home/"
fi
if [ -n "$shared_skills" ] && [ -d "$shared_skills" ]; then
  install -d -m 0755 "$home/05_Knowledge"
  ln -sfn "$shared_skills" "$home/05_Knowledge/skills"
  ln -sfn 05_Knowledge/skills "$home/skills"
fi

# Self-contained pre-push: the user host has no shared Home dispatcher.
install -d -m 0755 "$home/.githooks"
cat > "$home/.githooks/pre-push" <<'HOOK'
#!/usr/bin/env sh
set -eu
cd "$(git rev-parse --show-toplevel)"
exec ./scripts/check.sh
HOOK
chmod 0755 "$home/.githooks/pre-push"

python3 - "$slug" "$display" "$unit" "$home" <<'PY'
import sys, pathlib
slug, display, unit, home = sys.argv[1:5]
root = pathlib.Path(home)
def write(rel, text):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")

write("00_System/AGENTS.md", f"""# {display}'s Home — agent instructions

This is {display}'s private Home repo, hosted on the user host. Start sessions here;
work in the repo that owns the code. The numbered spine is canonical.

- 00_System/ — steering, context, index, log.
- 01_Inbox/ — unprocessed inputs.
- 02_Daily/ — session records, PLAN.md, hot.md.
- 03_Sources/ — immutable accepted sources.
- 04_Evergreen/ — durable notes.
- 05_Knowledge/ — MEMORY.md, glossary, docs, shared skills link.
- 06_Projects/ — projects owned by this Home.
- 07_Archives/ — superseded material.

Child repos live under {unit}/repos/ and are listed in 00_System/repo-map/index.md.
Canonical root names are relative symlinks into the numbered directories.

## Checks

Run ./scripts/check.sh before reporting done. The pre-push hook runs it automatically.
This Home is local-only; there is no forge remote by default.

## Working rules

- Write session detail to 02_Daily/YYYY-MM-DD.md; append to 00_System/log.md when a step advances.
- Keep repo-specific docs, plans and instructions in this Home.
- Use one worktree per feature: .worktrees/.
- Do not commit secrets; reference paths only.
- Do not commit unless the owner asks.
""")
write("00_System/CONTEXT.md", f"""# CONTEXT — {display}'s Home

You are in {display}'s private Home repo at {home}.

Read AGENTS.md, then the numbered spine. Child repos live under {unit}/repos/ and are
listed in 00_System/repo-map/index.md. This Home is local-only.
""")
write("00_System/MISSION.md", f"""# Mission

Give {display} one private Home repo for plans, notes, sessions and pointers to their
own repos, with the same numbered-spine pattern as the owner's Home.
""")
write("00_System/INTENT.md", """# Intent

- Start sessions in this Home.
- Keep the numbered spine 00_System/ through 07_Archives/.
- Keep child code and git history in repos/.
- Keep one canonical path per repo in 00_System/repo-map/.
- Run ./scripts/check.sh after structural changes.
- Do not write secrets; reference paths only.
""")
write("00_System/repo-map/index.md", f"""# Repo map

This Home is at {home}. Child repos live under {unit}/repos/.

| Name | Local path | Role | First read |
|---|---|---|---|
| home | {home} | Home repo | `AGENTS.md` |

Add a row for each child repo. Keep one canonical path per repo.
""")
write("00_System/repo-map/local.md", "# Local repos\n\nNo child repos yet.\n")
write("00_System/gitea-index.md", "# Forge index\n\nThis Home is local-only. No Gitea or GitHub remote is configured by default.\n")
write("00_System/vault-agent.md", """# Vault agent — local-only write discipline

- Work in the repo that owns the task.
- Keep child code and history under ../repos/.
- Write session detail to 02_Daily/YYYY-MM-DD.md.
- Do not copy secrets into this Home.
- Run ./scripts/check.sh after structural changes.
""")
write("05_Knowledge/MEMORY.md", f"""# Session Memory

> Standing state only. Replace, never append.

Updated: never

## Plan cursor

- 02_Daily/PLAN.md — no active plan yet.

## Durable facts

- This is a local-only Home for {display}; no forge remote is configured by default.

## Blockers

- None.
""")
write("05_Knowledge/GLOSSARY.md", f"""# Glossary

- **Home**: this local-only repository at {home}.
- **Child repo**: a repository under {unit}/repos/.
- **Spine**: the numbered 00_System/ through 07_Archives/ layout.
""")
write("02_Daily/PLAN.md", """---
title: Home plan
updated: never
current: done
---

# Home — Active Plan

> Single source of truth for multi-step work. The current: cursor names the step.

## Next

No active step. Add one when a task needs a plan.
""")
write("02_Daily/hot.md", "# Hot\n\nNo recent activity yet.\n")
write("00_System/local-only.md", "# Local-only Home\n\nThis Home is a hosted user Home: no `/mnt/knowledge` registry and no shared index.\n`bin/home fitness`, `skills`, `check` and `status` run the local-only check set.\n")
PY

install -d -m 0700 -o "$slug" -g "$slug" "$unit/.ssh"
umask 077
cat "$pubkey" > "$unit/.ssh/authorized_keys"
chown "$slug:$slug" "$unit/.ssh/authorized_keys"
chmod 0600 "$unit/.ssh/authorized_keys"
chown -R "$slug:$slug" "$unit"

# Local git repository and bare origin.
run_git() { sudo -u "$slug" -H env HOME="$unit" git -C "$home" "$@"; }
run_git init -b main >/dev/null
run_git config user.name "$display"
run_git config user.email "$slug@localhost"
run_git config core.hooksPath .githooks
run_git add -A
run_git commit -m "init: $display Home" >/dev/null
mkdir -p "$unit/remotes"
git init --bare --initial-branch=main "$unit/remotes/home.git" >/dev/null
chown -R "$slug:$slug" "$unit/remotes"
run_git remote add origin "$unit/remotes/home.git"
run_git push -u origin main >/dev/null

# SSH key only; no password login and no expired-password gate for key auth.
passwd -l "$slug" >/dev/null 2>&1 || true
chage -d -1 "$slug" 2>/dev/null || true

if [ "$skip_kvm" = "0" ] && getent group kvm >/dev/null 2>&1; then
  usermod -aG kvm "$slug"
fi

# One shared export of the users root to the cockpit host. The daemon runs as
# root and enforces per-user scoping; per-user directories stay 0700.
if [ "$skip_nfs" = "0" ] && [ -n "$nfs_client" ]; then
  install -d -m 0755 /etc/exports.d
  exports_file="/etc/exports.d/rls-users.exports"
  touch "$exports_file"
  line="$users_root $nfs_client(rw,sync,no_subtree_check,no_root_squash)"
  grep -qxF "$line" "$exports_file" || echo "$line" >> "$exports_file"
  exportfs -ra
fi

printf '{"slug":"%s","uid":%s,"gid":%s,"unit":"%s","home":"%s","ssh":"ssh -i <private-key> %s@<user-host>"}\n' \
  "$slug" "$uid" "$gid" "$unit" "$home" "$slug"
