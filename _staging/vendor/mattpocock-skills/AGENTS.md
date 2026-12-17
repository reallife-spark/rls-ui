# OpenCode guide for mattpocock-skills

## Up

- Home skill standard: `/mnt/knowledge/home/05_Knowledge/docs/agents/skill-authoring.md`
- Home pointer: `/mnt/knowledge/home/05_Knowledge/docs/mattpocock-skills.md`
- Parity record: `/mnt/knowledge/home/05_Knowledge/docs/agents/claude-parity.md`
- Source overview: `README.md`
- Vocabulary: `GLOSSARY.md`

This directory is the vendored source library for Matt Pocock's skills. `CLAUDE.md` stays beside this file for Claude Code users. This `AGENTS.md` is the OpenCode-native guide and carries the same working rules adapted for our setup.

## Repository layout

Skills live in bucket folders under `skills/`:

- `engineering/`: everyday coding work
- `productivity/`: everyday non-code workflow tools
- `misc/`: kept but rarely used, not promoted
- `in-progress/`: beta skills shared for feedback, not shipped
- `deprecated/`: no longer used

The promoted buckets are `engineering/` and `productivity/`. Skills in `misc/`, `in-progress/` and `deprecated/` are not promoted.

## Authoring and promotion rules

- Every promoted skill is linked from the top-level `README.md` and listed in `skills/` bucket documentation. Each entry in the top-level README links the skill name to its `SKILL.md`.
- Each bucket folder has a `README.md` listing every skill with a one-line description and a link to its `SKILL.md`. Promoted bucket READMEs group entries as user-invoked and model-invoked; non-promoted buckets use a flat list.
- Promoted skills have a human-facing page at `docs/<bucket>/<skill-name>.md` following `.agents/writing-docs.md`. A finished page covers what the skill does, when to reach for it, common questions and how to tell it is working. Non-promoted buckets get no docs page. A removed promoted skill keeps its page marked archived.
- Every `SKILL.md` says whether it is user-invoked or model-invoked. In OpenCode, discovery comes from the description and agent skill permissions; upstream `.claude-plugin` manifests and `claude plugin validate` are Claude Code publishing mechanics only.
- `ask-matt` is the router for every user-reachable skill. When a skill is added, renamed, removed or changed in a way that affects its flow, re-read and update the router so it does not point at stale material.
- Upstream install blocks are copied from `.agents/install-block.md`. For Home consumption, promotion goes through `05_Knowledge/skills/manifest.json`, `.catalog.json`, `skills/default` links and `bin/home fitness`, not through Claude Code plugin manifests or marketplaces.
- Upstream `scripts/link-skills.sh` links into `~/.claude/skills` and `~/.agents/skills`. Do not point OpenCode at `~/.claude/skills`; Home's advertised set comes from `skills/default`, with the `~/.agents/skills` compatibility link.
- Write prose without em-dashes in `SKILL.md` files, docs, `README.md`, `CHANGELOG.md`, ADRs, changesets and code comments. When a sentence reaches for a dash, rewrite it with a comma, colon, period, parentheses or conjunction. Never do a blind character substitution.
- Every skill that dispatches a subagent tells it to start with a fresh context window. Some harnesses, including OpenCode subagents, do not inherit the parent conversation; state that explicitly and include a complete brief.
- This tree is provenance and update material unless copied into a unit's bootstrap tree. Do not load the whole tree into OpenCode's skill paths.

## Canonical names

Triage labels keep their canonical names. See `docs/agents/triage-labels.md`. Issues are judged against `SCOPE.md`.
