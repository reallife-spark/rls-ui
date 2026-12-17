---
title: OpenCode chat and context
audience: user
order: 3
summary: Use the OpenCode pane and the fallback chat, choose retrieval context and ask about the apps.
keywords: opencode, chat, context, local ai, retrieval, rag, cag, fusion, scope, sources, help, rls mobile, model
---

# OpenCode chat and context

## OpenCode pane

The right-hand pane defaults to the OpenCode Desktop UI served through the daemon. Use it to start or continue sessions in the active workspace. The pane keeps its place when you switch the center workspace.

If the daemon or OpenCode proxy is unavailable, the pane falls back to the bespoke RLS UI chat. The fallback keeps voice, office and context sync and reports the offline state. A chat is tied to the active workspace; changing the workspace or repository changes the files the assistant can see.

The model can be chosen in the OpenCode menu. The help context is part of the workspace, not the model, so every model sees the same app help.

## Asking how to use the apps

RLS UI chat answers questions about **RLS UI** by default. Ask normally, for example “How do I open Studio?” or “Where is the terminal?”, and the answer uses the [RLS UI help](../README.md) pages.

To get instructions for the **RLS Mobile** Android app, name it explicitly, for example “How do I connect RLS Mobile to my server?”. Only then does the chat answer from the bundled RLS Mobile user guide. An ambiguous question about “the app” is answered for RLS UI.

If the help pages do not cover something, the assistant should say so instead of inventing a screen or setting. The source pages are under `docs/help/`.

## Local AI and retrieval

Settings include the Local AI chat and its retrieval layers. These are independent controls:

- **RAG** searches the active repo, the Home index or device files, depending on the selected sources and scope.
- **CAG** adds a cached prefix from the active repo, such as the spine, session state, docs or profile.
- **Fusion** combines cached context with search evidence in one answer.
- **Scope** chooses how wide search reaches; **sources** chooses which tools may be used.

Turning retrieval off does not change which app the chat answers about. It only removes the optional workspace and search context.

## Workspace context

The active repository and session determine which files the assistant can read. In multi-user mode the session runs inside the user's sandbox or workspace, so its files and tools belong to that account. A question about a repository file should name the file or the repository; a question about using RLS UI is answered from the help pages.
