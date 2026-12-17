---
title: Workspaces, Files and Graph
audience: user
order: 2
summary: Use the Cockpit, Studio, VM, Desktop and Gitea workspaces, the file explorer and the graph.
keywords: workspace, cockpit, studio, vm, office, desktop, gitea, local ai, files, explorer, graph, starmap, terminal, splitter, reset layout
---

# Workspaces, Files and Graph

## The shell

The shell has three columns: file explorer, center workspace and OpenCode. Drag a splitter to resize a pane; a percentage HUD appears while dragging. Double-click a splitter, or use **Reset Split**, to return to the configured default. The telemetry strip at the top keeps its four node pills; select one for detail, and use its **+** to add an SSH monitor target.

## Cockpit

Cockpit shows the active repository graph and a terminal. The graph has 2D and 3D modes. Use the controls to zoom, recenter, isolate a node, switch labels and edit the style. Drag to pan, pinch or scroll to zoom, and select a node to see its links and detail.

The terminal drawer is collapsed by default and toggled from the center header. When the daemon is live it is a real shell in the active repository. Hide and show it without losing the running session; switch repositories to move the shell to the new root.

Bare cockpit verbs such as `help` are handled by the cockpit; normal commands and pipelines go to the shell. **Clear** clears the visible terminal text, and the close control detaches it.

## Studio

Studio is the file editor and preview. Focus a text file in the explorer to bind it to Studio. Edit on one side and see the rendered preview update on the other. Saving writes through the daemon. When a file changes on disk while you have unsaved edits, the editor reports the conflict and offers **Reload from disk** or **Keep local** instead of overwriting your work.

Agent edits arrive as a diff banner. **Accept Patch** writes the change; **Revert** restores the previous content. Both are refused while your own edit is unsaved.

## VM / Office

The **VM** workspace hosts the Collabora editor for shared Word, Excel and PowerPoint documents. Open a document from the shared repository and edit with other people in real time. Saving follows the WOPI lock; an agent or another writer cannot overwrite a document while it is locked.

## Desktop

**Desktop** connects to a remote desktop sandbox through noVNC. Use it for work that needs a full desktop, including graphical tools, while the rest of the cockpit stays open. The connection may show as unavailable when the desktop service or tunnel is not running.

## Gitea

**Gitea** opens the same-origin forge inside the workspace. Sign-in uses your RLS UI account, so you do not need a separate session for the tab.

## File explorer

The explorer lists the active repository. Expand a folder to fetch the next level on demand; very large folders are paginated or truncated while subfolders stay available. Select a file for the inspector and preview. The repo selector changes the active repository for the explorer, Studio, graph and terminal.
