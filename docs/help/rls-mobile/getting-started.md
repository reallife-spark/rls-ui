---
title: Getting started
audience: user
order: 2
summary: Install RLS Mobile, connect it to a server or cockpit, and open your first session.
keywords: install, fdroid, apk, connection, server, ip, port, password, demo, first session
---

# Getting started

RLS Mobile is an Android client for an OpenCode server. The server does the coding work; the phone shows sessions, files, the graph and chat. Without a server you can try the demo or use Local AI on the phone.

## Install

Install the signed APK from the releases page, or add the self-hosted F-Droid repository `https://real-life.dev/fdroid/repo` in an F-Droid client under **Settings → Repositories → +**.

## Start a server

On the computer that will run sessions, start OpenCode in server mode. For example:

```sh
opencode serve --hostname 0.0.0.0 --port 4096
```

Use a password with `OPENCODE_SERVER_PASSWORD` when other devices can reach the port. On the phone, enter the address you can reach from the network or tunnel: a LAN IP, WireGuard address, or tunnel hostname.

## Add a connection

1. Open **Settings → Connections** and tap **Add Connection**.
2. Enter the server address and port, plus the password if one is set. The username defaults to `opencode`; change it in the advanced options when the server uses another account.
3. Save the connection and make it active.

The app opens on **Cockpit**. If no connection is active, the Sessions screen offers **Add Connection**, **Try a demo (no server needed)** and the setup guide.

## First session

Open **Sessions** from Cockpit. With a live connection, tap the new-session button, pick a project directory on the server (or the server default), and create the session. Type a message in the composer and send it.

## Cockpit features

Files, Graph, the Gitea tab and office features need the rls-ui daemon. Set its address under cockpit settings, then use **Settings → Cockpit → Sign in to cockpit**. Without the daemon those panes stay in their offline or mock state.

## Permissions

Grant notifications if you want to be told when a task finishes or needs approval. Microphone permission is only requested when you record audio for a message. Biometric permissions are used only if you turn on the security locks.
