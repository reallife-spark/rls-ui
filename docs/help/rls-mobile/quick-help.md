---
title: Quick help
audience: user
order: 1
summary: The short map of RLS Mobile: tabs, connecting, chat, Local AI and settings.
keywords: overview, start, help, how to use, app, connect, chat, local ai, settings
---

# Quick help

RLS Mobile connects your phone to an OpenCode server running on your computer or a hosted cockpit, and also runs a small AI model on the phone itself.

## Main tabs

- **Cockpit** opens the shared workspace view: Files, Graph, Workspace and the OpenCode chat pane. This is the starting tab.
- **Graph** shows the repository relationship graph.
- **Local AI** runs a model installed on this phone. It works without an OpenCode server.
- **Settings** holds connections, security, notifications, appearance, privacy, Local AI options, cockpit sign-in and this documentation.
- **Gitea** opens the configured forge in the app.

## Connect to a computer

1. On the computer, run OpenCode in server mode, for example `opencode serve --hostname 0.0.0.0 --port 4096`. Set `OPENCODE_SERVER_PASSWORD` if the server is reachable by others.
2. In RLS Mobile open **Settings → Connections** and add the address, port and password.
3. Start the connection and open **Cockpit**. The Sessions button opens the session list, where you can create a new session.

For cockpit features such as Files, Graph, Gitea and sign-in, set the **Daemon URL** under cockpit settings and sign in with the cockpit account.

## Chat

Open **Sessions** from Cockpit to see conversations. Tap a session to continue it, or create a new session and choose its project directory. In a chat you can send text, images and recordings, mention files or commands, approve or deny tool requests, and stop a running answer.

## Local AI

Download a model under **Local AI** first. Chats then run entirely on the phone. **Workplace Context** lets the model read the active session's workspace when that session is selected. Retrieval options control extra search and cached context. Separate from those options, RLS Mobile always includes its own app help so the local model can answer questions about how to use this app.

## Settings worth knowing

- **Security:** require biometrics to open the app or send a message, and lock it immediately.
- **Notifications:** choose which events notify you.
- **Appearance:** switch theme and hide the native tab header.
- **Privacy:** control usage analytics and open the privacy policy.
- **Cockpit → Sign in to cockpit:** one login for the cockpit, Gitea and office features.
- **Documentation:** read the full help offline.

If a screen needs a server or sign-in and you do not have one, RLS Mobile still opens in demo or offline mode where available.
