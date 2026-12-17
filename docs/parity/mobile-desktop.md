# Mobile → desktop menu parity

Source of truth: `reallife-spark/rls-mobile` `06_Projects/opencode-mobile/app/`.
Target: `reallife-spark/rls-ui` shell, workspaces and settings.

The mobile app is an Expo/React Native client. Its menu structure is a tab
shell plus bottom sheets and stack screens. The desktop maps that structure to
the config-driven cockpit: five workspace modes, a settings dialog, and the
Local AI workspace. Native-only capabilities keep the same row and state but
are labelled as desktop adaptations rather than faked.

## Menu inventory and mapping

| Mobile surface | Mobile source | Desktop implementation | Status |
|---|---|---|---|
| Cockpit tab | `app/(tabs)/cockpit.tsx`, `CockpitView` | `cockpit` workspace: Files, graph, terminal, OpenCode, telemetry, workspace switcher | Existing |
| Graph tab | `app/(tabs)/graph.tsx`, `GraphScreen`, `GraphStyleSheet` | `graph` view + graph styler (`src/views/graph.ts`) with classic and star-map controls | Existing |
| Local AI tab | `app/(tabs)/local-ai.tsx` | New `local-ai` workspace (`src/views/local-ai.ts`) with Models, Conversations, Chat, Context tabs | Added |
| Gitea tab | `app/(tabs)/gitea.tsx` | `gitea` workspace (`src/views/gitea.ts`) with frame, fallback, retry, reload and open-in-browser | Extended |
| Settings tab | `app/(tabs)/settings.tsx` | Settings dialog (`src/ui/settings-panel.ts`) with Workspace, Appearance, Connections, Local AI, Cockpit, Office, Notifications, Security, Privacy, About | Added |
| Settings → Connections | `app/settings/connections.tsx` | Connections section in the settings dialog: add/edit/delete/activate, page size | Added |
| Local AI → conversations | `app/local-ai/index.tsx` | Local AI → Conversations tab with local conversation store | Added |
| Local AI → chat | `app/local-ai/chat.tsx` | Local AI → Chat tab; adapter-backed, honest unavailable state without an adapter | Added |
| Local AI → context | `app/local-ai/context.tsx` | Local AI → Context tab: active repo/focus, workplace context, device access, GPU, budget, configured roots | Added |
| Cockpit workspace leaf menu | `WorkspaceLeaf.tsx` | Mode switcher (`graph`, `studio`, `vm`/Office, `desktop`, `gitea`, `local-ai`) | Existing + Local AI |
| OpenCode actions | `OpenCodePane.tsx` | Chat/Desktop tabs, permissions, voice, CWD/focus, office actions, activity ledger | Existing |
| Session library / model / agent / variant pickers | `SessionLibrarySheet`, `ModelPicker`, `VariantPicker`, `SlashPopover` | OpenCode picker bar (`src/views/opencode.ts`) with Sessions, Model, Agent, Variant and `+ New`; catalog and sessions load from `/api/agent`, `/api/command`, `/api/provider`, `/api/model` and `/api/session` | Added |
| Slash commands | `SlashPopover`, server commands | Input starting with `/` opens the command picker; a known command is sent through `/session/:id/command` | Added |
| Question prompt | `QuestionPrompt` | `question.asked` renders options and a dismiss action; replies go to `/session/:id/form/:id/reply` with a v1 fallback | Added |
| Reasoning / tool cards | `ReasoningBlock`, `ToolCallCard` | `message.part.updated` renders reasoning and tool cards, including input, output, status and errors | Added |
| Tool diffs | `DiffView` inside `ToolCallCard` | Edit/write tool inputs render added/removed lines through the shared `diffText`; `apply_patch` renders the raw patch | Added |
| Images / file attachments | `ImageAttachments` | Composer Attach control reads up to four files as data URLs and sends them in the prompt `files` list | Added |
| OS notification permission | `notifications.setup` | Desktop notification sender (`src/data/desktop-notifications.ts`) uses the browser Notification API; Settings requests permission and shows its state | Added (browser adapter) |

## Desktop adaptations

These rows exist with the same label and stored state, but the platform
primitive does not:

| Mobile feature | Desktop behaviour |
|---|---|
| Biometric app lock / send | Stored toggles, disabled, marked "unavailable in the browser build"; the OS session owns unlock |
| OS notification permission and categories | Browser Notification API adapter; categories are stored and permission is requested explicitly. Notifications are suppressed while the tab is focused |
| Draw-over-other-apps overlay permission | Not applicable; no overlay surface is created |
| Hide native tab header | `compactHeader` reduces the 38 px header and hides the breadcrumb/ratio readout |
| Language selection | Persisted; desktop strings remain English until a desktop catalog lands |
| Update check | Version is shown from the build; links to Gitea/GitHub/docs are provided |
| Local AI on-device LiteRT | Daemon-backed Ollama adapter (`server/localai.go`) at `/local-ai/*`; set `localAi.baseUrl` in `config/daemon.json`, then point Settings → Local AI at `http://127.0.0.1:8787/local-ai`. Every action stays disabled while the adapter is absent |

## Persistence

- Browser overrides stay in `localStorage` key `rls-ui:config`.
- New checked-in baselines: `config/preferences.json`, `config/connections.json`, `config/local-ai.json`.
- `Save to repo` writes the new files in dev; static builds keep export/reset only.
- No secrets are stored. Connection entries hold name, URL, type and directory only.

## Verification

- `npm run check` runs unit tests, `tsc --noEmit`, the Vite build and the headless-Chromium smoke.
- New unit coverage: `tests/mobile-parity.test.ts` (preferences normalization, connection CRUD, Local AI catalog/client).
- New smoke checks: Local AI workspace and tabs, and every settings section.
- The canonical gate is `bin/home verify rls-ui` from `/mnt/knowledge/home`.

## Local AI adapter

The daemon owns the Optional Local AI adapter in `server/localai.go`:

1. Set `localAi.baseUrl` in `config/daemon.json` to an Ollama-compatible origin (for example `http://127.0.0.1:11434`).
2. Optionally map the desktop catalog ids to served models with `localAi.models`.
3. Restart the daemon. `GET /health` then advertises `local-ai`.
4. Settings → Local AI should point at `http://127.0.0.1:8787/local-ai` (the checked-in default).

Endpoints: `GET /local-ai/status`, `POST /local-ai/chat`, `POST /local-ai/chat/stream`, `POST /local-ai/models/download`, `POST /local-ai/models/load`, `DELETE /local-ai/models/{id}`, `POST /local-ai/self-test`. The browser never sees the Ollama address.

- `/status` returns the served model names; the Local AI picker uses them when the adapter is live and falls back to the mobile LiteRT catalog otherwise.
- `/chat/stream` proxies Ollama's NDJSON as SSE and emits `text`, `tool` and `status` frames; the chat renders chunks, tool cards and a status line as they arrive, can cancel the stream, and falls back to the completed `/chat` call when streaming is absent.
- On `session.idle`, the desktop chat re-reads the session once to fill model/token/cost metadata if the server did not emit `message.updated` token data.
- Set `localAi.tools: true` to expose read-only `list_repo_files` and `read_repo_file` over the configured repos. The adapter runs a bounded tool loop (`maxToolRounds`, default 2), streams `tool` frames with input/output, and keeps every path inside a configured root.
- The notification adapter is verified in headless Chromium: CDP grants the browser permission, then the smoke asserts the focused tab is suppressed and an unfocused tab sends.

## Follow-ups

1. Visually confirm the OS notification prompt once in a desktop profile. Permission grant, focused suppression and unfocused send are already covered by the headless Chromium check; only the native prompt rendering needs a human.
2. Extend the Local AI tool set beyond read-only repo listing/reading if write or shell tools are wanted; the current set is deliberately read-only and root-confined.
