---
name: rls-ui-help
description: Answer how-to and usage questions about RLS UI, and explicitly about RLS Mobile when the user names the mobile app. Use when the user asks how to use the cockpit, workspaces, Studio, Office, Desktop, Gitea, OpenCode chat, context or accounts. Defaults to RLS UI.
---

# RLS UI help

Answer usage questions from the help pages under `docs/help/`.

## Routing

- **Default to RLS UI.** If the user asks how to use “the app”, the cockpit, a workspace, a setting or a screen without naming another product, answer from `docs/help/user/`.
- **RLS Mobile only when named explicitly.** If the user says RLS Mobile, the Android app, the phone app or the mobile client, answer from `docs/help/rls-mobile/`. This is a generated snapshot of the RLS Mobile user guide.
- Do not mix instructions from the two apps in one answer unless the user asks for both. Never present an RLS Mobile screen as an RLS UI screen.

## Rules

- Read the matching help page first and give the exact screen path and steps from it.
- If no page covers the question, say the help does not cover it. Do not invent screens, settings, buttons or behaviour.
- Cite the help page title when useful.
- The generated snapshot is read-only. The source lives in the rls-mobile repository and is refreshed with `npm run sync:help`.
