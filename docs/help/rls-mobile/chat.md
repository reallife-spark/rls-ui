---
title: Chat and sessions
audience: user
order: 3
summary: Create sessions, send messages and attachments, handle approvals and use chat commands.
keywords: chat, session, message, attach, image, audio, permission, approval, question, stop, model, command, mention
---

# Chat and sessions

## Open and create sessions

Tap the sessions button in Cockpit to open the session list. Tap a conversation to open it, long-press or use its menu to rename or delete it, and use the new-session action to start another. A new session asks for its project directory: choose a recent project, browse the server's folders, or enter a path manually.

## Send a message

Type in the composer at the bottom and send it. The composer also supports:

- **Attachments:** add an image from the camera or library.
- **Voice:** record audio and send it with the message.
- **Commands and mentions:** type `/` for commands or `@` to mention files and other context offered by the session.

While an answer is running you can stop it. You can also edit an earlier message where the server supports it; the change is applied by reverting and resending.

## Approvals and questions

When a tool needs permission, a prompt appears in the conversation. Read what it will do, then approve or deny it. Some actions may offer a choice to remember the decision. When the assistant asks a question, use the question prompt to answer before the run continues.

## Messages and diffs

Assistant messages can contain formatted text, code blocks, tool calls and file changes. Tap a tool card or a shortened message to see the full input, result or text. File edits show a diff; review it before accepting or reverting when the action is offered.

## Notifications

With notifications enabled, RLS Mobile alerts you for permission requests, questions, completed tasks, errors and connection changes. Configure each category under **Settings → Notifications**. Tapping a session notification opens that session; a connection notification opens Cockpit.

## If a send fails

Check the connection banner at the top of the chat. A reconnecting banner means the app is retrying the server link; wait for it to reconnect, then resend. If the server rejected the message, the error appears on the message or in a banner with the next action to take.
