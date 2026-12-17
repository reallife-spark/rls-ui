---
title: Accounts and troubleshooting
audience: user
order: 4
summary: Sign in, manage services, fix missing panes, terminal, Office, desktop or chat problems.
keywords: account, login, password, admin, service, permission, offline, daemon, terminal, office, collabora, desktop, vnc, chat, fixed, troubleshooting
---

# Accounts and troubleshooting

## Signing in

Open the deployed RLS UI app and sign in with your account. On the first sign-in you may be asked to replace a one-time password. Passwords and session storage are handled by the local auth service; the browser does not hold your password after sign-in.

An admin can create users and choose a permission level for each service. If a feature is off for your account, its tab or request is refused rather than showing another user's data. An admin account always keeps access to the cockpit surfaces.

## The OpenCode pane is unavailable

The pane needs the daemon and its loopback OpenCode proxy. If either is down, the bespoke fallback chat opens and shows the offline state. Check that you are signed in and that the daemon is reachable; reload the page after the daemon recovers.

A chat is also tied to the workspace. If the assistant cannot see a file, select the repository/workspace that contains it and ask again.

## Files or graph do not update

Live files and the graph need the daemon. Without it the cockpit uses sample data and labels the offline state. When the daemon is reachable, an external file change appears after the watcher event. If a save is refused, another process changed the file first: choose **Reload from disk** or **Keep local** when the conflict banner appears.

## Studio edits do not save

Studio writes need the daemon's file capability and a valid session. **Save to repo** in development mode writes only to allow-listed `config/*.json` files; static builds offer copy/download instead. A conflict message means the file changed on disk; reload or keep your local text before retrying.

## Office documents are locked

Office editing is protected by a WOPI lock. While the Collabora editor holds the lock, agent or API writes are refused. Close the editor or let it release the lock before an agent tries to write. If the Office editor does not load, check that the Office bridge and Collabora service are running and that your account has Office access.

## The desktop does not connect

Desktop needs the VNC tunnel and the sandbox VM. If the tab says unavailable, the service or tunnel is not running for this account or host. Ask an admin to check the desktop configuration. The rest of the cockpit remains usable.

## Terminal problems

A live terminal needs the daemon's PTY capability. Without it the cockpit keeps its simulated terminal and makes no network request. In a live shell, bare cockpit verbs are handled by the cockpit; ordinary commands and pipelines go to the shell. Switching repositories moves the shell; hiding the terminal does not stop it.

## Reset the layout

Double-click a splitter or use **Reset Split** to restore the configured pane sizes. **Reset to repo default** in Settings clears browser-local overrides and reloads values from `config/*.json`; it does not change repository files.
