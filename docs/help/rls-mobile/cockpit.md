---
title: Cockpit, Files and Graph
audience: user
order: 5
summary: Use the Cockpit workspace, browse files, inspect the graph and sign in to the daemon-backed features.
keywords: cockpit, files, graph, workspace, opencode pane, daemon, sign in, offline, mock, session
---

# Cockpit, Files and Graph

## Cockpit

Cockpit is the starting tab. It switches between the shared workspace panes:

- **Files** browses the active repository.
- **Graph** shows the repository's nodes and links.
- **Workspace** hosts the shared work surface for the selected session.
- **OpenCode** shows the chat pane for the selected session and has the sessions button that opens the full session list.

The cockpit bar at the top shows the selected session and can switch between recent sessions. If no session exists, open Sessions to create one.

## Files

Files are read from the rls-ui daemon. When the daemon is not connected, the pane shows its offline mock tree. With the daemon connected, the header says **live · daemon** and a refresh button reloads the tree.

Opening a folder lists it on demand. Very large folders are truncated with a note; open a subfolder to narrow the list. Files need a cockpit sign-in when the daemon requires one.

## Graph

Graph shows nodes for files and links between them. Use the controls to zoom, recenter, switch labels and styles, isolate a node, and choose the repository and scope. Tap a node to see its outgoing links and backlinks.

Large graphs are limited for smooth motion; the HUD reports when nodes are clustered or limited. Drag to pan, pinch to zoom and tap a node to inspect it.

## Signing in and offline mode

Set the daemon address in connection or cockpit settings. Then use **Settings → Cockpit → Sign in to cockpit**. One login covers the daemon, Gitea and office features. The session can sign out after an idle period; sign in again to continue.

Without the daemon, the panes still render with sample data so you can explore the layout. The header labels the offline state. Live files, graph data and office documents return when the daemon is reachable and you are signed in.
