---
title: Troubleshooting
audience: user
order: 7
summary: Fix connection, sign-in, chat, notification and Local AI problems.
keywords: problem, error, offline, connection failed, authentication, sign in, reconnect, notification, model, gpu, context, slow, demo
---

# Troubleshooting

## The server connection does not work

Check that OpenCode is running in server mode and that the address and port are reachable from the phone. On a phone network, the computer's LAN IP is usually needed; outside that network use the tunnel or WireGuard address. If the server uses a password, check it together with the username (`opencode` by default).

A connection banner in a chat retries automatically. Wait for it to reconnect before resending. If credentials were rejected, edit the connection and check the username and password.

## Cockpit panes show offline or mock data

Files, Graph and office features need the rls-ui daemon. Set its address in cockpit settings and sign in with the cockpit account. If the daemon is unreachable, the app keeps the offline layout on purpose; the header labels it. Check the daemon URL and that the phone can reach it.

## I was signed out after being idle

The cockpit session follows the idle sign-out window under **Settings → Session**. Running sessions on the server continue. Sign in again to use cockpit services. You can change the window or sign out this device immediately from the same screen.

## Notifications do not arrive

Open Android's app notification settings and allow notifications for RLS Mobile. Then check the categories under **Settings → Notifications**. Notifications also need a live connection for server events; Local AI chats do not produce server notifications.

## A message will not send

Server updates can be required for newer message actions. If an action such as editing a sent message is not supported, update the server and try again. Check the connection banner and resend after reconnecting.

## Local AI does not load

Make sure a model is downloaded in the Local AI tab and that the phone has enough free memory. Loading can fail if another app is using too much memory or if graphics acceleration fails; the app reports the reason and can fall back to the other backend. Keep the app in the foreground while loading.

If answers get short or cut off, the context window is full. Start a new conversation or reduce the workplace context loaded for the session.

## Local AI gives a wrong answer about the app

App questions should use the bundled help shown in **Settings → Documentation**. If a topic is missing there, the local model has no reliable instruction for it. Use the help pages as the source of truth rather than guessing from general model knowledge.

## A chat is using another model or no workspace

Check which model is selected for Local AI and whether a session is selected for Workplace Context. Without a session the local model has no workspace files; it can still answer general questions and RLS Mobile app-help questions from the bundled help.

## Trying the app without a server

On the Sessions screen with no connection, choose **Try a demo (no server needed)**. The demo replays a scripted session through the real chat, diff and permission screens and needs no network.
