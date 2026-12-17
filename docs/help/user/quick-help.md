---
title: Quick help
audience: user
order: 1
summary: The short map of RLS UI: panes, workspaces, accounts and chat.
keywords: overview, start, help, how to use, app, workspaces, cockpit, studio, opencode, login
---

# Quick help

RLS UI is the browser cockpit at the deployed app URL. It has three main regions:

- **File explorer** on the left for the active repository.
- **Center workspace** for the selected mode: Cockpit, Studio, VM/Office, Desktop and Gitea.
- **OpenCode** on the right for chat. The default tab is the full OpenCode Desktop UI; the bespoke chat tab is the offline fallback.

The telemetry strip across the top shows the cluster nodes and their detail. Splitters between panes can be dragged, show their percentage while moving, and reset when double-clicked.

## Sign in

Open the deployed app and sign in with your RLS UI account. The first sign-in may ask you to replace the one-time password. One account covers the cockpit, Gitea, Office documents and chat; each service can be enabled or disabled for a user by an admin.

## Workspaces

Use the mode switcher in the center header:

- **Cockpit** shows the repository graph with a collapsible terminal below it.
- **Studio** shows a document or UI source on one side and a live preview on the other.
- **VM** opens the Office editor for shared Word, Excel and PowerPoint documents.
- **Desktop** opens the remote desktop sandbox.
- **Gitea** opens the same-origin forge.
- **Local AI** runs the local model and its context tools when your account has them.

The file explorer and OpenCode pane stay in place when you switch the center workspace.

## Files and editing

Pick the repository in the explorer. Expand folders to load their contents, select a file to inspect it, and open a text file in Studio to edit it. Changes save back to the daemon and conflict with an external edit are shown instead of overwriting it.

## Chat

Ask in the OpenCode pane for agent work in your workspace. You can also ask how to use RLS UI: the chat has this help available and answers about RLS UI by default. If you ask about the RLS Mobile Android app explicitly, it can use the bundled mobile guide.

## Settings and help

**Settings** holds theme, layout, graph style, daemon and account controls. **Reset to repo default** clears browser overrides in this browser; it does not change the repository files. The default layout, graph style and other presentation values come from `config/*.json` in the repository.
