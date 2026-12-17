import { escapeHtml, events, state } from '../state.ts';
import { getOpenCodeProvider, type OpenCodeMessage } from '../data/opencode-client.ts';
import { getRepoRegistry } from '../data/repo-store.ts';
import {
  absoluteAddress, contextSnapshot, dataUrlText, displayAddress, formatBytes, formatTokenCount,
  isTextMime, withTokenCounts, type ContextEntry, type ContextSnapshot,
} from '../data/context-ledger.ts';
import { deriveContextEntries, fetchDaemonRepos, fetchTextFile, pickSession, repoForDirectory, toRepoRelativePath } from '../data/context-source.ts';
import { createExactTokenCounter, type TokenCountResult } from '../data/context-tokenize.ts';
import { daemonCapability, getDaemonRuntime } from '../data/daemon-runtime.ts';
import { focusFile, switchRepository } from './file-explorer.ts';
import type { RepoInfo } from '../data/live-repos.ts';

let body: HTMLElement | null = null;
let wired = false;
let refreshTimer: number | null = null;
let renderSeq = 0;
let snapshot: ContextSnapshot = { sessionId: undefined, entries: [], totals: contextSnapshot(undefined, []).totals, compacted: false };
let repos: RepoInfo[] = [];
let repoRoot: string | undefined;
let model = '';
let refreshing = false;
const expanded = new Set<string>();
const tokenized = new Map<string, ContextEntry>();
const attempted = new Set<string>();

function sourceTone(source: ContextEntry['source']): string {
  if (source === 'prompt') return 'text-gh-green';
  if (source === 'tool' || source === 'studio') return 'text-gh-accent';
  if (source === 'instruction' || source === 'config') return 'text-gh-amber';
  return 'text-gh-muted';
}

function setText(id: string, text: string): void {
  const element = document.getElementById(id);
  if (element) element.textContent = text;
}

function depthOf(entry: ContextEntry): number {
  if (entry.kind === 'folder') return Math.max(0, entry.path.split('/').filter(Boolean).length - 1);
  return Math.max(0, entry.parentPath ? entry.parentPath.split('/').filter(Boolean).length : 0);
}

function ancestorsVisible(entry: ContextEntry): boolean {
  if (!entry.parentPath) return true;
  const absolute = entry.parentPath.startsWith('/');
  let current = '';
  for (const part of entry.parentPath.split('/').filter(Boolean)) {
    current = current ? `${current}/${part}` : part;
    if (!expanded.has(absolute ? `/${current}` : current)) return false;
  }
  return true;
}

function renderBody(): void {
  if (!body) return;
  const entries = withTokenCounts(snapshot.entries, Object.fromEntries(tokenized));
  if (!snapshot.sessionId) {
    body.innerHTML = '<div class="p-3 text-[11px] text-gh-muted">No live OpenCode session. Open the Chat tab and pick a session, then Refresh.</div>';
    return;
  }
  const visible = entries.filter(entry => entry.kind === 'folder' || ancestorsVisible(entry));
  if (visible.length === 0) {
    body.innerHTML = '<div class="p-3 text-[11px] text-gh-muted">This session has not exposed any files yet.</div>';
    return;
  }
  body.innerHTML = visible.map(entry => {
    const pad = 8 + depthOf(entry) * 12;
    if (entry.kind === 'folder') {
      const open = expanded.has(entry.path);
      return `<div data-ctx-folder="${escapeHtml(entry.path)}" class="flex items-center gap-1.5 py-0.5 rounded hover:bg-gh-hover cursor-pointer" style="padding-left:${pad}px">` +
        `<span class="text-gh-muted text-[9px] w-3">${open ? '▾' : '▸'}</span>` +
        `<span class="text-[10px]">📁</span>` +
        `<span class="truncate text-[11px] text-gh-text">${escapeHtml(entry.name || entry.path)}</span>` +
        `<span class="ml-auto text-[9px] ${sourceTone(entry.source)}">${escapeHtml(entry.source)}</span></div>`;
    }
    const tokens = entry.tokenBasis === 'exact' ? `${formatTokenCount(entry)} tok` : 'tok —';
    return `<div data-ctx-file="${escapeHtml(entry.path)}" data-ctx-address="${escapeHtml(absoluteAddress(entry))}" class="flex items-start gap-1.5 py-1 rounded hover:bg-gh-hover cursor-pointer" style="padding-left:${pad + 16}px">` +
      `<span class="text-gh-accent text-[10px] mt-0.5">·</span>` +
      `<div class="min-w-0 flex-1">` +
      `<div class="truncate text-[11px] text-gh-text">${escapeHtml(entry.name)}</div>` +
      `<div class="truncate text-[9px] text-gh-muted font-mono">${escapeHtml(displayAddress(entry))} · ${escapeHtml(entry.confidence)} · ${formatBytes(entry.sizeBytes)} · ${tokens}</div>` +
      `</div>` +
      `<span class="text-[9px] ${sourceTone(entry.source)} shrink-0">${escapeHtml(entry.source)}</span></div>`;
  }).join('');
}

function renderHeader(): void {
  const totals = contextSnapshot(snapshot.sessionId, snapshot.entries).totals;
  setText('studio-context-session', snapshot.sessionId ? snapshot.sessionId.slice(0, 8) : 'no session');
  setText('studio-context-summary', `${totals.files} files · ${totals.folders} folders · ${formatBytes(totals.bytes)} · ${totals.tokenizedFiles > 0 ? `${totals.exactTokens} tok` : 'tok —'}`);
}

async function resolveSession(): Promise<{ id: string; directory?: string } | null> {
  const provider = getOpenCodeProvider();
  if (!provider.live) return null;
  const sessions = await provider.listSessions().catch(() => []);
  // While the embedded Desktop UI is the active tab it drives the server
  // directly; the provider's pinned session is stale there, so follow the
  // newest session instead.
  const desktopTab = document.getElementById('opencode-tabs')?.closest<HTMLElement>('aside')?.dataset.opencodeTab === 'desktop';
  const selected = desktopTab ? null : provider.status().sessionID;
  const session = pickSession(sessions, selected, state.cwd);
  return session ? { id: session.id, directory: session.directory } : null;
}

function modelFor(messages: OpenCodeMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].model) return messages[index].model as string;
  }
  return '';
}

async function contentFor(entry: ContextEntry, repo: RepoInfo | undefined, daemonUrl: string): Promise<string | undefined> {
  if (entry.url?.startsWith('data:')) {
    return isTextMime(entry.mime) ? dataUrlText(entry.url) : undefined;
  }
  if (!isTextMime(entry.mime)) return undefined;
  const address = absoluteAddress(entry);
  const target = address ? repoForDirectory(address, repos) : repo;
  const relative = address ? toRepoRelativePath(address, target) : entry.path;
  if (!target || !relative) return undefined;
  const file = await fetchTextFile(daemonUrl, target.id, relative);
  return file?.content;
}

async function countTokens(entries: ContextEntry[], messages: OpenCodeMessage[], repo: RepoInfo | undefined): Promise<void> {
  const runtime = getDaemonRuntime();
  const daemonUrl = runtime.baseUrl;
  if (!daemonUrl || !daemonCapability('tokenize') || !model) return;
  const counter = createExactTokenCounter({
    daemonUrl,
    canTokenize: () => daemonCapability('tokenize'),
    model: () => model,
    fetch: (url, init) => fetch(url, init),
  });
  for (const entry of entries) {
    if (attempted.has(entry.id)) continue;
    attempted.add(entry.id);
    const text = await contentFor(entry, repo, daemonUrl);
    if (text === undefined) continue;
    const result: { entry: ContextEntry; result: TokenCountResult } = await counter.count(entry, text);
    if (result.result.ok) tokenized.set(entry.id, result.entry);
  }
}

export async function refreshStudioContext(): Promise<void> {
  if (!body || refreshing) return;
  refreshing = true;
  try {
    const seq = ++renderSeq;
    const session = await resolveSession();
    if (seq !== renderSeq) return;
    if (!session) {
      snapshot = contextSnapshot(undefined, []);
      renderHeader();
      renderBody();
      return;
    }
    const provider = getOpenCodeProvider();
    const messages = provider.live ? await provider.listMessages(session.id).catch(() => [] as OpenCodeMessage[]) : [];
    if (seq !== renderSeq) return;
    const base = getDaemonRuntime().baseUrl;
    repos = base ? await fetchDaemonRepos(base).catch(() => getRepoRegistry()) : [...getRepoRegistry()];
    if (seq !== renderSeq) return;
    const repo = repoForDirectory(session.directory, repos)
      || repos.find(item => item.id === state.repo)
      || repos[0];
    repoRoot = repo?.root;
    model = modelFor(messages);
    snapshot = contextSnapshot(session.id, deriveContextEntries({
      sessionId: session.id,
      directory: session.directory || repoRoot,
      messages,
      repoRoot,
    }));
    for (const entry of snapshot.entries) {
      if (entry.kind === 'folder' && (!entry.parentPath || entry.parentPath === '/')) expanded.add(entry.path);
    }
    tokenized.clear();
    attempted.clear();
    renderHeader();
    renderBody();
    await countTokens(snapshot.entries, messages, repo);
    if (seq !== renderSeq) return;
    renderHeader();
    renderBody();
  } finally {
    refreshing = false;
  }
}

function schedule(): void {
  if (refreshTimer !== null) window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => { refreshTimer = null; void refreshStudioContext(); }, 400);
}

async function openEntry(path: string, address: string): Promise<void> {
  const target = address ? repoForDirectory(address, repos) : undefined;
  if (target && target.id !== state.repo) {
    await switchRepository(target.id);
  }
  const active = getRepoRegistry().find(item => item.id === state.repo);
  const root = active?.root || repoRoot;
  const relative = address && root && address.startsWith(`${root}/`) ? address.slice(root.length + 1) : path;
  if (relative && !relative.startsWith('/')) focusFile(relative);
}

export function mountStudioContext(root: ParentNode): void {
  body = root.querySelector<HTMLElement>('#studio-context-body');
  const refresh = root.querySelector<HTMLElement>('#studio-context-refresh');
  refresh?.addEventListener('click', () => { void refreshStudioContext(); });
  body?.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    const folder = target.closest<HTMLElement>('[data-ctx-folder]');
    if (folder) {
      const path = folder.dataset.ctxFolder!;
      if (expanded.has(path)) expanded.delete(path);
      else expanded.add(path);
      renderBody();
      return;
    }
    const file = target.closest<HTMLElement>('[data-ctx-file]');
    if (file) {
      const address = file.dataset.ctxAddress || '';
      void openEntry(file.dataset.ctxFile!, address);
    }
  });
  if (!wired) {
    wired = true;
    for (const event of ['daemon:ready', 'tree:updated', 'studio:save', 'opencode:stream', 'opencode:session', 'file:edited']) {
      events.on(event, schedule);
    }
    events.on('studio:context:show', () => { void refreshStudioContext(); });
    // The embedded OpenCode Desktop UI edits sessions directly on the server,
    // so no provider event fires here. Poll while the Context tab is visible so
    // it follows the newest session the user is driving in that frame.
    window.setInterval(() => {
      if (!body?.isConnected || refreshing) return;
      if (document.getElementById('studio-context-container')?.classList.contains('hidden')) return;
      schedule();
    }, 6000);
  }
  void refreshStudioContext();
}
