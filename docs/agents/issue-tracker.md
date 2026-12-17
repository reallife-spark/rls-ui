# Issue tracker: Gitea

Issues and specs for this repo live on the daily Gitea forge. Use `gitea-issue` and `gitea-pr` for all operations. Both commands read the token from the encrypted credential store through `gitea-cred`; never pass tokens on the command line or put them in vault files.

Git access uses the LAN root URL (`http://192.168.178.135:10009/<owner>/<repo>.git`). `https://real-life.dev/gitea/` is the read-only web UI: git smart-HTTP there returns 403.

## Conventions

- Every command takes an explicit `owner/repo`; do not rely on inferring a forge from `origin`. The GitHub remote is an archive mirror, never the filing target.
- **Create an issue**: `gitea-issue create reallife-spark/rls-ui --title "..." --body "..."` (or `--body-file <path>` for long bodies). Repeat `--label name` to apply labels by name.
- **Read an issue**: `gitea-issue view reallife-spark/rls-ui 42`.
- **List issues**: `gitea-issue list reallife-spark/rls-ui --state all` (`open`, `closed`, `all`); filter with `--label name`.
- **Comment**: `gitea-issue comment reallife-spark/rls-ui 42 --body "..."`.
- **Apply labels**: `gitea-issue label reallife-spark/rls-ui 42 --label ready-for-agent`.
- **Assign**: `gitea-issue assign reallife-spark/rls-ui 42 --assignee reallife-spark`.
- **Close / reopen**: post the explanation with `comment`, then `gitea-issue close reallife-spark/rls-ui 42` or `gitea-issue reopen reallife-spark/rls-ui 42`.
- **Sub-issues**: Gitea's SDK does not expose a native sub-issue relation here. Put `Part of #<parent>` at the top of the child body and link the parent from its Notes.
- **Blocking**: use Gitea's native issue dependency: `gitea-issue blocked-by reallife-spark/rls-ui 42 --other reallife-spark/rls-ui 17` makes 17 block 42; `gitea-issue blocks reallife-spark/rls-ui 17 --other reallife-spark/rls-ui 42` is the same edge from the other side. Read blockers with `gitea-issue blocked-by reallife-spark/rls-ui 42`. A ticket is unblocked when every returned blocker is closed. Where dependencies are unavailable, fall back to a `Blocked by: #<n>` line in the child body.
- Label strings come from `docs/agents/triage-labels.md` in the target repo.

File issues only into repos owned by the user's Gitea account. Never file into an archive or upstream mirror.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues:

- **List / read**: `gitea-pr list <owner/repo> --state open`, `gitea-pr view <owner/repo> <number>`.
- **Create**: `gitea-pr create <owner/repo> --head <branch> --base main --title "..." --body-file <path>`.
- **Comment / merge**: `gitea-pr comment <owner/repo> <number> --body "..."`, `gitea-pr merge <owner/repo> <number> --style squash`.
- Gitea shares one number space across issues and PRs. `gitea-issue view` and `gitea-pr view` both resolve a number; fall back to the other when the surface is ambiguous.

## When a skill says "publish to the issue tracker"

Create a Gitea issue with `gitea-issue create`.

## When a skill says "fetch the relevant ticket"

Read it with `gitea-issue view`.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with child tickets.

- **Map**: an issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body: `gitea-issue create <owner/repo> --title "..." --body-file <path> --label wayfinder:map`.
- **Child ticket**: an issue with `Part of #<map>` at the top of its body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Add native blocking edges with `--other` where needed.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: list open issues, drop those with an open blocker or an assignee; first in map order wins.
- **Claim**: `gitea-issue assign <owner/repo> <n> --assignee <your-gitea-user>`.
- **Resolve**: comment the answer, `gitea-issue close <owner/repo> <n>`, then append a context pointer to the map's Decisions-so-far.

This repo's tracker namespace is `reallife-spark/rls-ui`. GitHub is the archive mirror only.
