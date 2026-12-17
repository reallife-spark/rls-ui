# ADR 0020 — Voice in the OpenCode pane and glasses display profile

Status: accepted. Spec authority: `reallife-spark/home#17`.

## Context

The cockpit has a live OpenCode pane but no spoken conversation, while whisper already owns computer-side capture and Piper synthesis. Browser speech recognition exists but behaves differently by browser, and a Piper worker is unauthenticated and must not be addressed directly from page code. The same menu graph must remain usable on an external display or glasses without a native rewrite.

## Decision

- `src/data/voice-contract.ts` mirrors whisper's sanitizer exactly (fenced block → ` Code block omitted. `, strip `*` `#` backticks `_`, trim), classifies only `no-speech` and `aborted` as benign, and speaks only on a genuine busy→idle transition.
- `src/data/speech-input.ts` wraps the Web Speech API in the shared start/result/end/error lifecycle: permission is touched only at `start()`, interim text is shown while listening, the trimmed final transcript is delivered once on `end`, and abort/cleanup are no-ops unless this instance started listening.
- `src/data/speech-output.ts` prefers Piper through the daemon and falls back to browser `SpeechSynthesis`. Raw PCM is wrapped in a minimal WAV container locally. Mute and unmount stop output.
- The daemon adds a gated `POST /api/voice/synthesize` capability that sanitizes again, bounds text size, proxys to the configured Piper URL with a timeout and returns raw PCM. Its address comes from config, never from browser source; the daemon stays on its loopback bind.
- The `gh-*` palette and full menu graph are unchanged. A glasses profile sets `data-glasses="on"` and only enlarges type and hit targets; `auto` follows a wide display, with explicit `off` and `on` settings.

## Considered options

- Direct browser-to-Piper fetch: rejected for CORS and for exposing the unauthenticated worker address in page source.
- Moving the voice turn into the daemon: rejected; the clients keep explicit transcript submission and submission ownership.
- Hiding menus in a glasses layout: rejected; parity is component equivalence, not a reduced native menu.
- WebRTC or a CDN speech package: rejected; no new runtime dependency and no external assets.

## Consequences

- Browser support is capability-negotiated: unsupported recognition reports `voice unavailable` and never pretends to listen.
- A stopped daemon or missing capability degrades to browser speech and leaves the existing mock views intact.
- Voice settings follow `Config override`/`Reset to repo default` and require reload for providers; the glasses profile applies instantly.
- Real microphone, speaker and XREAL/DeX validation remain a human device handoff; the unit and headless gates only prove seams.

## Verification

`npm run check` (152 unit tests, typecheck, build, 53 headless smoke checks), `npm run smoke:voice` (stub Piper, capability negotiation, raw PCM proxy, sanitizer fixture) and `cd server && go test ./... && go vet ./... && go build ./...`.
