---
title: Local AI
audience: user
order: 4
summary: Run a model on the phone, use context and retrieval, and ask about RLS Mobile itself.
keywords: local ai, model, download, offline, context, workplace, retrieval, rag, cag, scope, sources, device, gpu, help
---

# Local AI

Local AI runs a model on the phone. Prompts and chat content do not leave the device, and it works without an OpenCode server.

## Install and open a model

Open the **Local AI** tab and download one of the offered models. After it is installed, start a chat. The header shows the loaded backend and the context window. Model loading can take a moment on first use.

## Chats and context

Local AI keeps its own conversation list. **Workplace Context** lets the model read the active session's instruction, memory and project files when a session is selected. If there is no session, the chat still works, but it has no workspace files. The Context screen lists what was loaded and lets you exclude files from the next load.

**Full phone access** lets the model read documents and media you pick from the phone. Nothing is read unless you select it.

## Retrieval

Under **Settings → Local AI → Retrieval** (also in the Local AI Context tab) you can tune the optional context layers:

- **Retrieval (RAG)** searches repo, Home or device sources for evidence. Prefetch searches before answering. Agentic and Hybrid still prefetch on the phone, because the on-device model cannot call tools there.
- **Cached context (CAG)** keeps a stable prefix from the active repo, such as its spine, session state, docs or profile.
- **Fusion** combines cached context and search evidence in one answer.
- **Scope** limits search to the active context, configured repos, or Home.
- **Sources** chooses Repos, Home index and/or Device files.

These settings can all be switched off. The app help described below stays active regardless.

## Asking how to use RLS Mobile

Every Local AI chat includes RLS Mobile's bundled help and adds the help pages relevant to your question. You can ask things like “How do I connect to my server?”, “Where do notifications live?” or “How do I use the cockpit?”. The answer comes from the bundled help for this app version, not from the model's general knowledge.

If the help does not cover something, the model is expected to say so. Open **Settings → Documentation** to read the full help, including the developer guide.

## Limits

The phone model has a smaller context window than a server model. Long chats and large files leave less room for the answer; start a new conversation or reduce the loaded context when answers get truncated. Keep the phone powered and the app in the foreground while a model loads.
