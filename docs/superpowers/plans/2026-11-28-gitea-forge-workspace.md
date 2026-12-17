# Gitea Forge Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a fifth `Forge` workspace to `rls-ui` embedding the real Gitea UI, and serve the built app at `https://real-life.dev/ui/` so the iframe is same-origin with `/gitea/`.

**Architecture:** A pure URL resolver decides whether the target can be framed; a registered `gitea` view renders either the iframe or an explicit same-origin fallback. The workspace is data in `config/workspaces.json` and a fifth tab in the existing mode switcher, so the generic `SplitContainer` and shared leaves are untouched. Deployment is a same-origin nginx alias to the committed `dist/`; Gitea's `ROOT_URL` and the LAN-only git path do not change.

**Tech Stack:** framework-free TypeScript, Vite 7 (`base: './'`), Tailwind 3 `gh-*` tokens, `node:test` via `tsx`, headless-Chromium CDP smoke, nginx on `megasrv`.

**Spec:** `/mnt/knowledge/home/05_Knowledge/docs/superpowers/specs/2026-11-28-gitea-window-design.md`

## Global Constraints

- Work from a worktree created at execution time via `using-git-worktrees`; write code, history and `dist/` in `/mnt/knowledge/rls-ui`.
- Do not commit unless the owner explicitly asks. Each task ends with a passing verification checkpoint, not a commit.
- Every view implements `ViewDefinition` and is registered in `src/views/registry.ts`; do not add a switch to `shell.ts`.
- `config/*.json` is the runtime source of truth; `localStorage` holds overrides only; `dist/` is committed and built with `base: './'`.
- Keep the 18/50/32 three-pane split, the shared `file-explorer` and `opencode` leaves, the 38 px telemetry strip and the dark `gh-*` palette.
- `npm run check` (unit tests, `tsc --noEmit`, Vite build, headless smoke) must pass before deployment.
- Gitea URL is exactly `https://real-life.dev/gitea/`; `ROOT_URL`, DNS, certificate and WireGuard are unchanged; git smart HTTP stays `403` at the edge.
- No GitHub change; no header stripping or local Gitea proxy; no secrets in the tree.

## Review Focus

- Local origin `http://127.0.0.1:4173`: the user must see an explicit "Open Gitea" fallback, not a blank frame — Task 1 unit test and Task 2 smoke check.
- Deployed origin `https://real-life.dev/ui/`: `/gitea/` must resolve to the absolute public URL, not `/ui/gitea/` — Task 1 unit test and Task 3 deployed smoke.
- Hostile or malformed workspace state (`//evil.example/…`, `javascript:…`): must fall back, never frame — Task 1 unit test.
- Workspace switching: mounting `forge` must preserve shared leaves and switching back must restore cockpit graph/terminal — Task 2 static test and smoke check.
- Deployed assets under `/ui/`: nginx regex/dotfile locations must not steal `*.js`/`*.css`, and `/gitea/` smart HTTP must stay blocked — Task 3 curl and deployed smoke checks.

---

### Task 1: Same-origin URL resolver

**Files:**
- Create: `/mnt/knowledge/rls-ui/src/data/gitea.ts`
- Test: `/mnt/knowledge/rls-ui/tests/gitea-target.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `export const GITEA_URL = 'https://real-life.dev/gitea/'` and `export function resolveGiteaTarget(rawUrl: string | undefined, origin: string): { kind: 'frame'; url: string } | { kind: 'fallback'; url: string }`. A target is framed only when `new URL(rawUrl ?? GITEA_URL, origin).origin === origin`; every other result is `fallback` carrying the public URL.

- [ ] **Step 1: Write the failing test**

```ts
import assert from 'node:assert/strict';
import test from 'node:test';
import { GITEA_URL, resolveGiteaTarget } from '../src/data/gitea.ts';

test('same-origin deployed app embeds the public Gitea URL', () => {
  assert.deepEqual(resolveGiteaTarget(GITEA_URL, 'https://real-life.dev'),
    { kind: 'frame', url: 'https://real-life.dev/gitea/' });
});

test('root-relative /gitea/ resolves under the deployed origin', () => {
  assert.deepEqual(resolveGiteaTarget('/gitea/', 'https://real-life.dev'),
    { kind: 'frame', url: 'https://real-life.dev/gitea/' });
});

test('local dev origin falls back instead of framing a cross-origin URL', () => {
  assert.deepEqual(resolveGiteaTarget(GITEA_URL, 'http://127.0.0.1:4173'),
    { kind: 'fallback', url: GITEA_URL });
});

test('cross-origin and non-http targets are refused', () => {
  for (const raw of ['//evil.example/gitea/', 'javascript:alert(1)']) {
    assert.deepEqual(resolveGiteaTarget(raw, 'https://real-life.dev'),
      { kind: 'fallback', url: GITEA_URL }, raw);
  }
});

test('missing state uses the public URL', () => {
  assert.deepEqual(resolveGiteaTarget(undefined, 'https://real-life.dev'),
    { kind: 'frame', url: GITEA_URL });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx tsx --test tests/gitea-target.test.ts`
Expected: FAIL because `src/data/gitea.ts` does not exist.

- [ ] **Step 3: Implement the resolver**

In `src/data/gitea.ts`, export `GITEA_URL` and `resolveGiteaTarget` with the signature above. Use `new URL(rawUrl ?? GITEA_URL, origin)` inside a `try`; a thrown `TypeError` or any origin mismatch returns `fallback`. Return the resolved `href` for `frame`. Do not special-case paths beyond the origin comparison.

- [ ] **Step 4: Run it to verify it passes**

Run: `npx tsx --test tests/gitea-target.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Checkpoint**

Run: `cd /mnt/knowledge/rls-ui && git diff --check`
Expected: no output.

### Task 2: Forge workspace view, configuration and smoke acceptance

**Files:**
- Create: `/mnt/knowledge/rls-ui/src/views/gitea.ts`
- Create: `/mnt/knowledge/rls-ui/tests/gitea-view.test.ts`
- Modify: `/mnt/knowledge/rls-ui/src/types.ts:1`
- Modify: `/mnt/knowledge/rls-ui/src/views/registry.ts:1-8,35-44`
- Modify: `/mnt/knowledge/rls-ui/config/workspaces.json:155-158`
- Modify: `/mnt/knowledge/rls-ui/src/views/markup.ts:108-121,160-165`
- Modify: `/mnt/knowledge/rls-ui/src/shell.ts:296-299`
- Modify: `/mnt/knowledge/rls-ui/scripts/smoke.mjs:32-40,1290-1292`

**Interfaces:**
- Consumes: `GITEA_URL` and `resolveGiteaTarget` from Task 1; `ViewContext`, `ViewDefinition.fromFactory`, `centerHeaderMarkup`.
- Produces: `createGitea(ctx: ViewContext, state?: Record<string, unknown>): HTMLElement`; `ViewName` includes `'gitea'`; `VIEW_REGISTRY.gitea`; workspace `forge`; DOM ids `gitea-frame`, `gitea-fallback`, `gitea-open-tab`, `mode-btn-forge`, `controls-forge`; smoke constants `giteaUrl` and `giteaFrameExpected`.

- [ ] **Step 1: Write the failing static test and smoke assertions**

Create `tests/gitea-view.test.ts`:

```ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const config = JSON.parse(read('../config/workspaces.json'));

test('forge workspace uses the three-pane layout with shared leaves', () => {
  const forge = config.workspaces.forge;
  assert.ok(forge, 'forge workspace missing');
  assert.deepEqual(forge.main.ratio, [0.18, 0.5, 0.32]);
  const leaves = JSON.stringify(forge.main.children);
  assert.match(leaves, /"view":"file-explorer","shared":true/);
  assert.match(leaves, /"view":"gitea"/);
  assert.match(leaves, /"view":"opencode","shared":true/);
});

test('gitea view is registered through the registry', () => {
  assert.match(read('../src/views/registry.ts'), /gitea: fromFactory\('gitea', createGitea\)/);
  assert.match(read('../src/types.ts'), /'gitea'/);
});

test('mode switcher and shell expose forge', () => {
  const markup = read('../src/views/markup.ts');
  assert.match(markup, /id="mode-btn-forge" data-workspace="forge"/);
  assert.match(markup, /id="controls-forge"/);
  assert.match(read('../src/shell.ts'), /'graph', 'studio', 'vm', 'desktop', 'forge'/);
});
```

In `scripts/smoke.mjs`, add `const giteaUrl = 'https://real-life.dev/gitea/';` beside the other constants, and insert this block immediately after the `active mode tab is selected and highlighted` check (before the orbit block):

```js
    const giteaFrameExpected = new URL(baseUrl).origin === 'https://real-life.dev';
    const forge = await evaluate(`(() => {
      window.__RLS__.setWorkspace('forge');
      return {
        workspace: window.__RLS__.workspace(),
        views: [...document.querySelectorAll('[data-view]')].map(el => el.dataset.view),
        frameSrc: document.getElementById('gitea-frame')?.getAttribute('src') || '',
        fallback: !!document.getElementById('gitea-fallback'),
        forgeTab: document.getElementById('mode-btn-forge')?.getAttribute('aria-selected'),
      };
    })()`);
    check('forge workspace mounts the Gitea view and keeps shared leaves',
      forge.workspace === 'forge' &&
      ['file-explorer', 'gitea', 'opencode'].every(view => forge.views.includes(view)), forge);
    const giteaFrameOk = giteaFrameExpected
      ? forge.frameSrc === giteaUrl && !forge.fallback
      : forge.frameSrc === '' && forge.fallback;
    check(giteaFrameExpected ? 'deployed origin embeds the public Gitea URL'
                             : 'cross-origin local dev shows an explicit Gitea fallback',
      giteaFrameOk, forge);
    check('forge tab participates in the mode-switcher tablist', forge.forgeTab === 'true', forge);
    await evaluate(`window.__RLS__.setWorkspace('cockpit')`);
    check('switching back restores the cockpit',
      (await evaluate(`window.__RLS__.workspace()`)) === 'cockpit');
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx tsx --test tests/gitea-view.test.ts` → FAIL (`forge` missing).
Run: `npm run smoke` → FAIL on `forge workspace mounts …` (harness serves `127.0.0.1`, so the fallback assertions also fail until the view exists).

- [ ] **Step 3: Implement the view and registration**

In `src/views/gitea.ts`, export `createGitea(ctx: ViewContext, state?: Record<string, unknown>): HTMLElement`. Build a `<section id="view-forge-workspace" data-view="gitea">`; resolve `typeof state?.url === 'string' ? state.url : GITEA_URL` through `resolveGiteaTarget(raw, window.location.origin)`. For `frame`, append an `iframe` with `id="gitea-frame"`, `title="Spark Development Forge"`, `allow="clipboard-read; clipboard-write; fullscreen"`, `className="w-full h-full border-0 bg-white"` and `src` set to the resolved URL; do not add a `sandbox` attribute, because Gitea needs its own same-origin application. For `fallback`, append a `<div id="gitea-fallback">` with a short explanation and a `<button id="gitea-open-tab">Open Gitea ↗</button>` whose click calls `window.open(target.url, '_blank', 'noopener')`. Set the iframe/fallback to fill the section.

In `src/types.ts:1`, add `'gitea'` to the `ViewName` union. In `src/views/registry.ts`, import `createGitea` and add `gitea: fromFactory('gitea', createGitea),` to `VIEW_REGISTRY`. Do not touch `shell.ts` view mounting.

- [ ] **Step 4: Add the workspace and mode-switcher tab**

Append this `forge` entry to `workspaces` in `config/workspaces.json`, after `desktop`; leave `active: "cockpit"` and all four existing workspaces unchanged:

```json
    "forge": {
      "id": "ws-forge",
      "main": {
        "id": "forge-root",
        "type": "split",
        "direction": "horizontal",
        "ratio": [0.18, 0.5, 0.32],
        "limits": [[0.1, 0.35], [0.25, 1], [0.18, 0.55]],
        "children": [
          { "id": "forge-files-tabs", "type": "tabs", "currentTab": 0,
            "children": [{ "id": "forge-files-leaf", "type": "leaf", "view": "file-explorer", "shared": true, "title": "Files / Root", "state": { "repo": "home" } }] },
          { "id": "forge-center", "type": "split", "direction": "vertical", "ratio": [1], "limits": [[1, 1]],
            "children": [{ "id": "forge-gitea-leaf", "type": "leaf", "view": "gitea", "title": "Forge", "state": { "url": "https://real-life.dev/gitea/" } }] },
          { "id": "forge-opencode-tabs", "type": "tabs", "currentTab": 0,
            "children": [{ "id": "forge-opencode-leaf", "type": "leaf", "view": "opencode", "shared": true, "title": "OpenCode" }] }
        ]
      }
    }
```

In `centerHeaderMarkup` (`src/views/markup.ts`), add a `mode-btn-forge` tab after `mode-btn-desktop` with the same classes as the inactive tabs, `data-workspace="forge"`, `role="tab"` and label `⌗ Forge`. Add `<div id="controls-forge" class="hidden flex items-center gap-1.5"><span class="text-[10px] text-gh-green bg-gh-bg border border-gh-border px-1.5 py-0.5 rounded">Gitea · self-hosted</span></div>` after `controls-desktop`. In `src/shell.ts:296`, change the controls array to `['graph', 'studio', 'vm', 'desktop', 'forge']`; the existing click/keyboard handlers and `setWorkspace` remain generic.

- [ ] **Step 5: Run the full check gate**

Run: `cd /mnt/knowledge/rls-ui && npm run check`
Expected: PASS — unit tests (including both new test files), `tsc --noEmit`, `vite build` into committed `dist/`, and the headless smoke including the four new checks. The local smoke must report the fallback branch (`gitea-frame` absent, `gitea-fallback` present).

- [ ] **Step 6: Checkpoint**

Run: `git diff --check`
Expected: no output. Do not commit.

### Task 3: Deploy rls-ui at `https://real-life.dev/ui/`

**Files:**
- Modify on host: `/etc/nginx/sites-available/real-life-dev` (`megasrv`)
- Deploy to host: `/var/www/spark/ui/` from `/mnt/knowledge/rls-ui/dist/`
- Record: `/mnt/knowledge/rls-ui/02_Daily/2026-11-28.md`; one line in `/mnt/knowledge/home/00_System/log.md`

**Interfaces:**
- Consumes: the passing `dist/` from Task 2.
- Produces: same-origin `/ui/` serving the built app; `/gitea/` unchanged and still eligible for the embedded frame.

- [ ] **Step 1: Confirm the server block before editing**

Run: `ssh -o BatchMode=yes megasrv 'sudo -n sed -n "1,30p" /etc/nginx/sites-available/real-life-dev'`
Expected: `server_name real-life.dev www.real-life.dev;`, `root /var/www/spark;`, `include /etc/nginx/snippets/agx64-gateway.conf;` and the `/gitea/` regex locations. Stop if any of these are missing.

- [ ] **Step 2: Back up and add the static location**

On `megasrv`, copy the config to `/etc/nginx/sites-available/real-life-dev.bak-$(date +%Y%m%dT%H%M%SZ)`, then insert immediately after the `agx64-gateway.conf` include and before the `/gitea/` locations:

```nginx
    location ^~ /ui/ {
        alias /var/www/spark/ui/;
        index index.html;
        try_files $uri $uri/ =404;
    }
```

`^~` is required: it beats the later asset regex and the dotfile-deny regex, both of which would otherwise steal `/ui/` requests. No DNS, certificate or WireGuard change.

- [ ] **Step 3: Publish the build**

Run from `/mnt/knowledge/rls-ui`:

```bash
tar -C dist -cf - . | ssh -o BatchMode=yes megasrv 'sudo -n install -d /var/www/spark/ui && sudo -n find /var/www/spark/ui -mindepth 1 -delete && sudo -n tar -C /var/www/spark/ui -xf -'
```

Expected: command exits 0; no file in the tree is root-owned by the local user.

- [ ] **Step 4: Validate and reload nginx**

Run: `ssh -o BatchMode=yes megasrv 'sudo -n nginx -t && sudo -n systemctl reload nginx'`
Expected: `syntax is ok`, `test is successful`, reload exits 0. On failure, restore the backup and stop.

- [ ] **Step 5: Verify public behaviour from outside the LAN**

Extract one hashed asset name from `dist/index.html`, then run:

```bash
curl -sS -o /dev/null -w 'ui %{http_code}\n' https://real-life.dev/ui/
curl -sS -o /dev/null -w 'asset %{http_code}\n' https://real-life.dev/ui/assets/<hashed-asset.js>
curl -sS -o /dev/null -w 'gitea %{http_code}\n' https://real-life.dev/gitea/
curl -sS -o /dev/null -w 'git-smart-http %{http_code}\n' 'https://real-life.dev/gitea/probe.git/info/refs?service=git-upload-pack'
```

Expected: `ui 200`, `asset 200`, `gitea 200`, `git-smart-http 403`.

- [ ] **Step 6: Verify the embedded frame against the deployed origin**

Run: `RLS_SMOKE_URL=https://real-life.dev/ui/ node scripts/smoke.mjs`
Expected: PASS, with `deployed origin embeds the public Gitea URL` reported and `gitea-frame` carrying `https://real-life.dev/gitea/`. If the frame is blank, inspect response headers for `X-Frame-Options` before changing code.

- [ ] **Step 7: Record the transition**

Append implementation detail to `/mnt/knowledge/rls-ui/02_Daily/2026-11-28.md` and one line to `/mnt/knowledge/home/00_System/log.md` naming the deployed path, the nginx change and the verification result. Do not commit.
