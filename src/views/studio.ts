import { studioMarkup } from './markup.ts';
import { focusFile, switchRepository } from './file-explorer.ts';
import { getActiveTree, getRepoRegistry } from '../data/repo-store.ts';
import type { FileNode } from '../data/repositories.ts';
import { CLUSTER_NODES, type ClusterSample } from '../data/telemetry.ts';
import { escapeHtml, events, state } from '../state.ts';
import { mountSplitter } from '../split-container.ts';
import { diffText, type TextDiff } from '../data/studio-diff.ts';
import {
  getStudioFileProvider,
  onStudioFileProvider,
  type StudioFile,
  type StudioFileChange,
  type StudioWriteResult,
} from '../data/studio-files.ts';
import type { ViewContext } from '../types.ts';
import { mountStudioContext } from './studio-context.ts';

interface StudioBinding {
  repo: string;
  path: string;
  version: string;
  synced: string;
  pendingDiff: { repo: string; path: string; before: string; after: string; version: string } | null;
  conflict: boolean;
  /** Content seen by the last clean external reload, used as the agent-diff baseline. */
  lastExternal: { before: string; after: string } | null;
}

const SAVE_DEBOUNCE_MS = 300;
let binding: StudioBinding | null = null;
let saveTimer: number | null = null;
let subscribed = false;
let activeFileUnsub: (() => void) | null = null;
let lastWriteError = '';
let lastAgentEdit = '';
let lastAgentEditAt = 0;

/** Repo Markdown is untrusted: only safe link schemes reach an href. */
function safeLink(target: string): string {
  const trimmed = target.trim();
  if (/^(https?:|mailto:)/i.test(trimmed) || (trimmed.startsWith('/') && !trimmed.startsWith('//')) ||
      /^[\w./-]+(?:[?#][^\s]*)?$/.test(trimmed)) {
    return trimmed;
  }
  return '#';
}

function inlineMarkdown(source: string): string {
  return escapeHtml(source)
    .replace(/\*\*(.+?)\*\*/g, '<strong class="text-gh-text">$1</strong>')
    .replace(/`(.+?)`/g, '<code class="bg-gh-bg px-1 rounded text-gh-green">$1</code>')
    .replace(/\[(.+?)\]\((.+?)\)/g, (_match, label: string, target: string) =>
      // source was already escaped above, so the target cannot break the attribute
      `<a class="text-gh-accent underline" href="${safeLink(target)}">${label}</a>`);
}

function renderMarkdown(markdown: string): string {
  let out = '', inCode = false;
  markdown.split('\n').forEach(line => {
    if (/^```/.test(line)) {
      out += inCode ? '</code></pre>' : '<pre class="bg-gh-bg border border-gh-border rounded p-2 text-[10px] overflow-x-auto"><code>';
      inCode = !inCode;
      return;
    }
    if (inCode) { out += `${escapeHtml(line)}\n`; return; }
    if (/^### /.test(line)) out += `<h3 class="text-sm font-semibold text-gh-purple mt-3 mb-1">${inlineMarkdown(line.slice(4))}</h3>`;
    else if (/^## /.test(line)) out += `<h2 class="text-base font-semibold text-gh-accent mt-3 mb-1">${inlineMarkdown(line.slice(3))}</h2>`;
    else if (/^# /.test(line)) out += `<h1 class="text-lg font-bold text-gh-text mt-2 mb-2">${inlineMarkdown(line.slice(2))}</h1>`;
    else if (/^[-*] /.test(line)) out += `<li class="ml-4 list-disc text-[11px]">${inlineMarkdown(line.slice(2))}</li>`;
    else if (/^\d+\. /.test(line)) out += `<li class="ml-4 list-decimal text-[11px]">${inlineMarkdown(line.replace(/^\d+\. /, ''))}</li>`;
    else if (!line.trim()) out += '<div class="h-1"></div>';
    else out += `<p class="text-[11px]">${inlineMarkdown(line)}</p>`;
  });
  return inCode ? out + '</code></pre>' : out;
}

type PreviewKind = 'markdown' | 'html-source' | 'text' | 'unsupported';

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdown']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);
const TEXT_EXTENSIONS = new Set(['.txt', '.json', '.yaml', '.yml', '.toml', '.ts', '.tsx', '.js', '.jsx', '.go', '.py', '.css', '.sh', '.sql', '.xml', '.csv', '.ini', '.env']);

/** Same four-way split as the mobile Studio, so an image never renders as prose. */
export function previewKind(path: string): PreviewKind {
  const match = path.match(/\.[A-Za-z0-9]+$/);
  const ext = (match?.[0] ?? '').toLowerCase();
  if (MARKDOWN_EXTENSIONS.has(ext)) return 'markdown';
  if (HTML_EXTENSIONS.has(ext)) return 'html-source';
  return TEXT_EXTENSIONS.has(ext) ? 'text' : 'unsupported';
}

function refreshDocPreview(root: ParentNode = document): void {
  const input = root.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  const preview = root.querySelector<HTMLElement>('#studio-markdown-preview');
  if (!input || !preview) return;
  const top = preview.scrollTop;
  const kind = binding ? previewKind(binding.path) : 'markdown';
  if (kind === 'markdown') {
    preview.innerHTML = renderMarkdown(input.value);
  } else if (kind === 'unsupported') {
    preview.innerHTML = `<div class="text-[11px] text-gh-muted leading-relaxed">` +
      `<div class="text-gh-text font-semibold mb-1">${escapeHtml(binding?.path ?? '')}</div>` +
      `No inline preview for this file type. Open it from the Files pane or in Gitea.</div>`;
  } else {
    preview.innerHTML = `<pre class="text-[10px] leading-relaxed whitespace-pre-wrap break-words text-gh-text">${escapeHtml(input.value)}</pre>`;
  }
  preview.scrollTop = top;
}

function setStatus(root: ParentNode, text: string): void {
  const status = root.querySelector<HTMLElement>('#studio-doc-status');
  if (status) status.textContent = text;
}

export type StudioMode = 'context' | 'editor';

/** Top-level Studio tabs, matching the mobile app: Context (default) and Editor. */
export function setStudioMode(mode: StudioMode, root: ParentNode = document): void {
  root.querySelector<HTMLElement>('#studio-context-container')?.classList.toggle('hidden', mode !== 'context');
  root.querySelector<HTMLElement>('#studio-editor-container')?.classList.toggle('hidden', mode !== 'editor');
  ['context', 'editor'].forEach(name => {
    const button = document.getElementById(`studio-tab-${name}`);
    if (!button) return;
    const active = name === mode;
    button.classList.toggle('bg-gh-purple', active);
    button.classList.toggle('text-gh-bg', active);
    button.classList.toggle('text-gh-muted', !active);
  });
  if (mode === 'context') events.emit('studio:context:show');
}

function setStudioSubMode(mode: 'doc' | 'ui', root: ParentNode = document): void {
  root.querySelector<HTMLElement>('#studio-doc-container')?.classList.toggle('hidden', mode !== 'doc');
  root.querySelector<HTMLElement>('#studio-ui-container')?.classList.toggle('hidden', mode !== 'ui');
  root.querySelectorAll<HTMLElement>('[data-editor-pane]').forEach(button => {
    const active = button.dataset.editorPane === mode;
    button.classList.toggle('bg-gh-purple', active);
    button.classList.toggle('text-gh-bg', active);
    button.classList.toggle('text-gh-muted', !active);
  });
}

function isUiFile(path: string): boolean {
  return /\.html?$/i.test(path);
}

function preserveScroll(root: ParentNode, apply: () => void): void {
  const input = root.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  const preview = root.querySelector<HTMLElement>('#studio-markdown-preview');
  const inputTop = input?.scrollTop ?? 0;
  const previewTop = preview?.scrollTop ?? 0;
  apply();
  if (input) input.scrollTop = inputTop;
  if (preview) preview.scrollTop = previewTop;
}

function conflictBanner(root: ParentNode): HTMLElement | null {
  let banner = root.querySelector<HTMLElement>('#studio-conflict-banner');
  if (banner) return banner;
  const doc = root.querySelector<HTMLElement>('#studio-doc-container');
  const diff = root.querySelector<HTMLElement>('#doc-diff-banner');
  if (!doc) return null;
  banner = document.createElement('div');
  banner.id = 'studio-conflict-banner';
  banner.className = 'hidden bg-[#2a1b1b] border-b border-gh-coral/50 px-3 py-2 flex items-center justify-between text-[11px] shrink-0';
  banner.innerHTML = `<span class="text-gh-coral">File changed on disk — your local edit was kept.</span>` +
    `<span class="flex items-center gap-1.5">` +
    `<button data-conflict-reload="true" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border text-gh-text hover:opacity-80">Reload from disk</button>` +
    `<button data-conflict-keep="true" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border text-gh-text hover:opacity-80">Keep local</button></span>`;
  doc.insertBefore(banner, diff?.nextSibling ?? null);
  return banner;
}

function showConflict(root: ParentNode, visible: boolean): void {
  conflictBanner(root)?.classList.toggle('hidden', !visible);
}

function showDiffBanner(root: ParentNode, path: string, diff: TextDiff): void {
  root.querySelector<HTMLElement>('#doc-diff-banner')?.classList.remove('hidden');
  const summary = root.querySelector<HTMLElement>('#doc-diff-summary');
  if (summary) summary.textContent = `OpenCode changed ${path} · ${diff.summary}`;
  let lines = root.querySelector<HTMLElement>('#doc-diff-lines');
  if (!lines) {
    lines = document.createElement('div');
    lines.id = 'doc-diff-lines';
    lines.className = 'hidden mt-1 font-mono text-[10px] max-h-24 overflow-y-auto';
    summary?.parentElement?.appendChild(lines);
  }
  if (lines) {
    lines.innerHTML = diff.lines.map(line =>
      `<div class="${line.kind === 'add' ? 'text-gh-green' : 'text-gh-coral'}">` +
      `${line.kind === 'add' ? '+' : '−'} ${escapeHtml(line.text)}</div>`).join('');
    lines.classList.remove('hidden');
  }
}

/** Offline fallback keeps the original canned diff; live files use a real diff. */
export function requestDocEdit(root: ParentNode = document): void {
  if (binding && getStudioFileProvider().live) return;
  state.pendingDocDiff = '\n\n## GPU / NPU Benchmarks (AI draft)\n\n' +
    '- `raxxar`: 88% GPU, 18/24 GB VRAM, 64°C\n' +
    '- `agx32`: 64% NPU, 41/64 GB unified memory\n' +
    '- `agx64`: 73% NPU, 48/64 GB unified memory\n\n' +
    '> Drafted by OpenCode from live telemetry snapshots.\n';
  root.querySelector<HTMLElement>('#doc-diff-banner')?.classList.remove('hidden');
  const summary = root.querySelector<HTMLElement>('#doc-diff-summary');
  if (summary) summary.textContent = 'OpenCode inserted real-time NPU/GPU telemetry benchmarks.';
  document.dispatchEvent(new CustomEvent('rls:message', { detail: { role: 'assistant', text: 'Proposed a new “GPU / NPU Benchmarks” section in cluster-architecture-report.md. Review the diff in Studio.' } }));
}

export function applyUiMutation(kind: 'compact' | 'cyber' | 'alert'): void {
  if (kind === 'compact') { state.uiTheme = 'compact'; state.uiCardCount = 1; }
  if (kind === 'cyber') { state.uiTheme = 'cyber'; state.uiCardCount = 2; }
  if (kind === 'alert') state.uiCardCount = Math.min(4, state.uiCardCount + 1);
  if (!binding) renderLiveUiSandbox();
  document.dispatchEvent(new CustomEvent('rls:message', { detail: { role: 'assistant', text: `Applied UI mutation ${kind} to ClusterControlWidget.tsx; hot-reload complete.` } }));
}

export function renderLiveUiSandbox(root: ParentNode = document): void {
  const element = root.querySelector<HTMLElement>('#live-ui-sandbox');
  if (!element) return;
  element.classList.remove('hidden');
  const neon = state.uiTheme === 'cyber';
  element.className = 'w-full max-w-xl rounded-xl border p-5 shadow-2xl transition-all duration-300 space-y-4 ' +
    (neon ? 'border-gh-purple/70 bg-[#160f26]/95 shadow-[0_0_30px_rgba(188,140,255,0.25)]' : 'border-gh-border bg-gh-panel/95');
  const cards = Array.from({ length: state.uiCardCount }, (_, i) => {
    const node = liveSamples[i % Math.max(1, liveSamples.length)] || CLUSTER_NODES[i % CLUSTER_NODES.length];
    return `<div class="rounded-lg border ${neon ? 'border-gh-purple/40 bg-gh-purple/5' : 'border-gh-border bg-gh-bg'} p-3">` +
      `<div class="flex items-center justify-between text-[11px] mb-2">` +
      `<span class="font-semibold ${neon ? 'text-gh-purple' : 'text-gh-text'}">${node.id}</span>` +
      `<span class="text-gh-green text-[10px]">● online</span></div>` +
      `<div class="flex items-end gap-3"><div><div class="text-[9px] text-gh-muted">CPU</div><div class="text-lg font-bold text-gh-text">${node.cpu}%</div></div>` +
      `<div><div class="text-[9px] text-gh-muted">GPU</div><div class="text-lg font-bold ${neon ? 'text-gh-purple' : 'text-gh-accent'}">${node.gpu}%</div></div>` +
      `<div class="flex-1 text-right text-[9px] text-gh-muted">${node.vram}<br/>${node.temp}°C</div></div>` +
      `<div class="mt-2 h-1.5 rounded-full bg-gh-border overflow-hidden"><div class="h-full ${neon ? 'bg-gh-purple' : 'bg-gh-accent'}" style="width:${node.cpu}%"></div></div></div>`;
  }).join('');
  element.innerHTML = `<div class="flex items-center justify-between"><div><div class="text-sm font-semibold text-gh-text">ClusterControlWidget</div>` +
    `<div class="text-[10px] text-gh-muted">Live component · hot-reloaded from OpenCode edits</div></div>` +
    `<span class="text-[10px] ${neon ? 'text-gh-purple' : 'text-gh-green'}">${neon ? 'Neon Glass · v1.5' : 'Dark Ops · v1.4'}</span></div>` +
    `<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">${cards}</div>`;
}

/** Latest telemetry from the strip; the UI sandbox must not invent numbers. */
let liveSamples: ClusterSample[] = [];

function setUiSandbox(root: ParentNode, html: string | null): void {
  const demo = root.querySelector<HTMLElement>('#live-ui-sandbox');
  if (!demo) return;
  let frame = root.querySelector<HTMLIFrameElement>('#live-ui-iframe');
  if (html === null) {
    demo.classList.remove('hidden');
    frame?.remove();
    return;
  }
  demo.classList.add('hidden');
  if (!frame) {
    frame = document.createElement('iframe');
    frame.id = 'live-ui-iframe';
    frame.title = 'Live UI file preview';
    // allow-scripts without allow-same-origin keeps the file in an opaque origin.
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.className = 'w-full h-full min-h-[320px] rounded-xl border border-gh-border bg-[#0b0f15]';
    demo.parentElement?.appendChild(frame);
  }
  frame.srcdoc = html;
}

async function renderUiFile(root: ParentNode, repo: string, path: string, content?: string): Promise<void> {
  const html = content ?? (await getStudioFileProvider().read(repo, path))?.content ?? null;
  setUiSandbox(root, html);
}

/** Applies a write result without clobbering local text on conflict. */
function applyWriteResult(root: ParentNode, result: StudioWriteResult, content: string, status: string, syncEditor: boolean): void {
  if (result.ok) {
    lastWriteError = '';
    if (binding) {
      binding.version = result.file?.version ?? binding.version;
      binding.synced = result.file?.content ?? content;
      binding.conflict = false;
    }
    if (syncEditor) {
      preserveScroll(root, () => {
        const input = root.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
        if (input) input.value = content;
      });
      refreshDocPreview(root);
    }
    showConflict(root, false);
    setStatus(root, status);
    if (binding) events.emit('studio:save', {
      repo: binding.repo, path: binding.path, version: binding.version,
    });
    return;
  }
  if (result.conflict && result.current && binding) {
    lastWriteError = result.error ?? 'conflict';
    binding.conflict = true;
    binding.version = result.current.version;
    binding.synced = result.current.content;
    showConflict(root, true);
    setStatus(root, 'Save conflict — local edit kept');
    return;
  }
  lastWriteError = result.error ?? '';
  setStatus(root, result.error ? 'Save failed' : 'Local draft');
}

function saveNow(root: ParentNode = document): void {
  const provider = getStudioFileProvider();
  if (!binding || !provider.live) {
    setStatus(root, 'Local draft');
    return;
  }
  const input = root.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  if (!input || input.value === binding.synced) return;
  const { repo, path, version } = binding;
  const content = input.value;
  void provider.write(repo, path, content, version).then(result => {
    if (binding?.repo === repo && binding.path === path) {
      applyWriteResult(root, result, content, 'Saved to disk', false);
    }
  });
}

function scheduleSave(root: ParentNode): void {
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => { saveTimer = null; saveNow(root); }, SAVE_DEBOUNCE_MS);
}

/** Loads a real file; the caller only supplies a repo id and repo-relative path. */
async function loadFile(root: ParentNode, repo: string, path: string): Promise<boolean> {
  const provider = getStudioFileProvider();
  if (!provider.live) return false;
  const file: StudioFile | null = await provider.read(repo, path);
  if (!file) return false;
  binding = {
    repo, path, version: file.version, synced: file.content,
    pendingDiff: null, conflict: false, lastExternal: null,
  };
  const input = root.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  const kind = previewKind(path);
  if (input) {
    input.readOnly = kind === 'unsupported';
    input.value = kind === 'unsupported' ? '' : file.content;
  }
  refreshDocPreview(root);
  setStatus(root, kind === 'unsupported' ? `${path} · no inline preview` : `Live · ${path}`);
  showConflict(root, false);
  root.querySelector<HTMLElement>('#doc-diff-banner')?.classList.add('hidden');
  if (isUiFile(path)) void renderUiFile(root, repo, path, file.content);
  else setUiSandbox(root, null);
  events.emit('studio:load', { repo, path, version: file.version });
  return true;
}

async function onExternalChange(change: StudioFileChange): Promise<void> {
  if (!binding || binding.repo !== change.repo || binding.path !== change.path) return;
  const { repo, path } = binding;
  const file = await getStudioFileProvider().read(repo, path);
  if (!file || !binding || binding.repo !== repo || binding.path !== path) return;
  // The daemon echoes our own writes on /ws/files. Treat a state we already
  // know as a no-op, otherwise a fast typist gets a false conflict banner.
  if (file.version === binding.version && file.content === binding.synced) return;
  if (isUiFile(path)) void renderUiFile(document, repo, path);

  const input = document.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  const dirty = !!input && input.value !== binding.synced;
  if (dirty) {
    binding.conflict = true;
    showConflict(document, true);
    setStatus(document, 'External change — local edit kept');
    return;
  }
  const before = binding.synced;
  preserveScroll(document, () => {
    const editor = document.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
    if (editor) editor.value = file.content;
  });
  binding.version = file.version;
  binding.synced = file.content;
  binding.conflict = false;
  binding.lastExternal = { before, after: file.content };
  showConflict(document, false);
  refreshDocPreview(document);
  setStatus(document, 'Reloaded from disk');
  events.emit('studio:reload', { repo, path, version: file.version });
}

async function onAgentEdit(payload: unknown): Promise<void> {
  const file = payload && typeof payload === 'object'
    ? (payload as { file?: unknown }).file : '';
  if (typeof file !== 'string' || !file) return;
  const now = Date.now();
  if (file === lastAgentEdit && now - lastAgentEditAt < 200) return;
  lastAgentEdit = file;
  lastAgentEditAt = now;

  const provider = getStudioFileProvider();
  const current = binding && provider.live && binding.path === file
    ? await provider.read(binding.repo, file) : null;
  if (!current || !binding || binding.path !== file) {
    if (!provider.live) requestDocEdit();
    return;
  }

  // The watcher usually reloads the agent's write into the editor before the
  // file:edited event arrives. lastExternal keeps the pre-write content so the
  // diff still shows what the agent changed; it is consumed once per event.
  // If the event wins the race, binding.synced is still the pre-write content.
  let before = binding.lastExternal?.after === current.content
    ? binding.lastExternal.before : binding.synced;
  const input = document.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  if (input && input.value !== binding.synced) before = input.value;
  const diff = diffText(before, current.content);
  binding.pendingDiff = {
    repo: binding.repo, path: file, before, after: current.content, version: current.version,
  };
  binding.lastExternal = null;
  showDiffBanner(document, file, diff);
  setStatus(document, `Agent proposed change · ${diff.summary}`);
  events.emit('studio:diff', { repo: binding.repo, path: file, added: diff.added, removed: diff.removed });
}

/** A dirty editor is unsaved work; never replace it behind the user's back. */
function refuseWhileDirty(root: ParentNode): boolean {
  if (!binding) return false;
  const input = root.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  if (!input || input.value === binding.synced) return false;
  binding.conflict = true;
  showConflict(root, true);
  setStatus(root, 'Local edit kept — resolve it before applying the diff');
  return true;
}

async function acceptDiff(root: ParentNode): Promise<void> {
  const input = root.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  if (!binding?.pendingDiff) {
    if (!state.pendingDocDiff || !input) return;
    input.value += state.pendingDocDiff;
    state.pendingDocDiff = null;
    root.querySelector<HTMLElement>('#doc-diff-banner')?.classList.add('hidden');
    setStatus(root, 'Patch accepted · Synced with OpenCode');
    refreshDocPreview(root);
    return;
  }
  if (refuseWhileDirty(root)) return;
  const { repo, path, version, after } = binding.pendingDiff;
  const result = await getStudioFileProvider().write(repo, path, after, version);
  if (result.ok) {
    binding.pendingDiff = null;
    root.querySelector<HTMLElement>('#doc-diff-banner')?.classList.add('hidden');
    events.emit('studio:diff-accept', { repo, path, version });
  }
  applyWriteResult(root, result, after, 'Patch accepted · Saved to disk', true);
}

async function revertDiff(root: ParentNode): Promise<void> {
  if (!binding?.pendingDiff) {
    state.pendingDocDiff = null;
    root.querySelector<HTMLElement>('#doc-diff-banner')?.classList.add('hidden');
    return;
  }
  if (refuseWhileDirty(root)) return;
  const { repo, path, version, before } = binding.pendingDiff;
  const result = await getStudioFileProvider().write(repo, path, before, version);
  if (result.ok) {
    binding.pendingDiff = null;
    root.querySelector<HTMLElement>('#doc-diff-banner')?.classList.add('hidden');
    events.emit('studio:diff-revert', { repo, path, version });
  }
  applyWriteResult(root, result, before, 'Patch reverted · Restored previous content', true);
}

/** Smoke hook: the current binding plus its dirty/conflict/state flags. */
export function studioStatus(): {
  live: boolean; repo: string | null; path: string | null; version: string;
  dirty: boolean; conflict: boolean; diffPending: boolean; iframe: boolean;
  lastWriteError: string;
} {
  const input = document.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  return {
    live: getStudioFileProvider().live,
    repo: binding?.repo ?? null,
    path: binding?.path ?? null,
    version: binding?.version ?? '',
    dirty: !!binding && !!input && input.value !== binding.synced,
    conflict: !!binding?.conflict,
    diffPending: !!binding?.pendingDiff,
    iframe: !!document.querySelector('#live-ui-iframe'),
    lastWriteError,
  };
}

/** Smoke hook: type into the source pane exactly as a user would. */
export function studioEdit(text: string): void {
  const input = document.querySelector<HTMLTextAreaElement>('#studio-markdown-input');
  if (!input) return;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function subscribeStudioChanges(): void {
  activeFileUnsub?.();
  activeFileUnsub = getStudioFileProvider().subscribe(change => { void onExternalChange(change); });
}

/** Flat file list for the Studio picker; folders are structure, not targets. */
function flattenFiles(nodes: FileNode[], out: string[] = []): string[] {
  nodes.forEach(node => {
    if (node.type === 'folder') {
      if (node.children) flattenFiles(node.children, out);
      return;
    }
    const path = node.path || node.name;
    out.push(path);
  });
  return out;
}

function populateStudioPickers(root: ParentNode): void {
  const repoSelect = root.querySelector<HTMLSelectElement>('#studio-repo-select');
  if (repoSelect) {
    const repos = getRepoRegistry();
    const current = binding?.repo || state.repo;
    repoSelect.innerHTML = repos.map(repo =>
      `<option value="${escapeHtml(repo.id)}"${repo.id === current ? ' selected' : ''}>${escapeHtml(repo.label)}</option>`).join('');
    repoSelect.classList.toggle('hidden', repos.length === 0);
  }
  const fileSelect = root.querySelector<HTMLSelectElement>('#studio-file-select');
  if (fileSelect) {
    const files = flattenFiles(getActiveTree());
    const current = binding?.path ?? '';
    fileSelect.innerHTML = files.map(path =>
      `<option value="${escapeHtml(path)}"${path === current ? ' selected' : ''}>${escapeHtml(path.split('/').pop() || path)}</option>`).join('');
    fileSelect.classList.toggle('hidden', files.length === 0);
  }
}

function subscribeStudioEvents(): void {
  if (subscribed) return;
  subscribed = true;
  events.on('file:edited', detail => { void onAgentEdit(detail); });
  document.addEventListener('file:edited', event => {
    void onAgentEdit((event as CustomEvent).detail);
  });
  events.on('file:focused', detail => {
    const focus = detail as { repo?: string; path?: string } | undefined;
    if (focus?.repo && focus.path) void loadFile(document, focus.repo, focus.path);
  });
  onStudioFileProvider(() => {
    const previous = binding;
    binding = null;
    subscribeStudioChanges();
    if (previous && getStudioFileProvider().live) void loadFile(document, previous.repo, previous.path);
    else setUiSandbox(document, null);
  });
  subscribeStudioChanges();
}

export function createStudio(_ctx: ViewContext): HTMLElement {
  const element = document.createElement('section');
  element.id = 'view-studio-workspace';
  element.dataset.view = 'studio';
  element.innerHTML = studioMarkup;

  const input = element.querySelector<HTMLTextAreaElement>('#studio-markdown-input')!;
  if (binding && getStudioFileProvider().live) {
    // A workspace remount must re-read the bound file; keeping the sample text
    // with a live binding would let the next debounced save clobber that file.
    void loadFile(element, binding.repo, binding.path);
  } else {
    input.value = '# Cluster Architecture Report\n\n**Status:** draft · synchronized with OpenCode\n\n' +
      '## Overview\n\nReal-Life Spark UI presents four monitored nodes in a single cockpit: `raxxar`, `agx32`, `agx64`, and `vmfarm`.\n\n' +
      '## Telemetry sources\n\n- `tegrastats` for Jetson/AGX nodes\n- NVIDIA DCGM / NVML for CUDA GPUs\n- `/proc/stat` for host CPU and memory\n\n' +
      'Ask OpenCode to draft the benchmark section, then review the diff before it lands here.';
    refreshDocPreview(element);
  }
  input.addEventListener('input', () => { refreshDocPreview(element); scheduleSave(element); });
  renderLiveUiSandbox(element);
  setStudioMode(binding ? 'editor' : 'context', element);
  setStudioSubMode('doc', element);
  mountStudioContext(element);
  conflictBanner(element);
  populateStudioPickers(element);
  element.querySelector<HTMLSelectElement>('#studio-repo-select')?.addEventListener('change', event => {
    const id = (event.target as HTMLSelectElement).value;
    if (!id) return;
    void switchRepository(id).then(() => {
      populateStudioPickers(element);
      const first = element.querySelector<HTMLSelectElement>('#studio-file-select')?.value;
      if (first) focusFile(first);
    });
  });
  element.querySelector<HTMLSelectElement>('#studio-file-select')?.addEventListener('change', event => {
    const path = (event.target as HTMLSelectElement).value;
    if (path) focusFile(path);
  });
  events.on('file:focused', () => {
    populateStudioPickers(document);
    setStudioMode('editor', document);
    setStudioSubMode('doc', document);
  });
  // A fresh mount must bind real content, not the sample report. Load directly:
  // the file:focused handler is registered later in this function.
  if (!binding && getStudioFileProvider().live) {
    const first = element.querySelector<HTMLSelectElement>('#studio-file-select')?.value;
    if (first) void loadFile(element, state.repo, first);
  }
  events.on('repo:switch', () => populateStudioPickers(document));
  events.on('daemon:ready', () => populateStudioPickers(document));
  events.on('telemetry:samples', payload => {
    const samples = payload as ClusterSample[] | undefined;
    if (!Array.isArray(samples) || samples.length === 0) return;
    liveSamples = samples;
    renderLiveUiSandbox(element);
  });

  element.querySelector('[data-doc-edit]')?.addEventListener('click', () => requestDocEdit(element));
  element.querySelector('[data-accept-diff]')?.addEventListener('click', () => { void acceptDiff(element); });
  element.querySelector('[data-reject-diff]')?.addEventListener('click', () => { void revertDiff(element); });
  element.querySelectorAll<HTMLElement>('[data-ui-mutation]').forEach(button => {
    button.addEventListener('click', () => applyUiMutation(button.dataset.uiMutation as 'compact' | 'cyber' | 'alert'));
  });
  element.querySelectorAll<HTMLElement>('[data-conflict-reload]').forEach(button => {
    button.addEventListener('click', () => {
      if (binding) void loadFile(element, binding.repo, binding.path);
    });
  });
  element.querySelectorAll<HTMLElement>('[data-conflict-keep]').forEach(button => {
    button.addEventListener('click', () => {
      showConflict(element, false);
      if (binding) binding.conflict = false;
      setStatus(element, 'Local edit kept');
    });
  });
  subscribeStudioEvents();

  const splitContainer = element.querySelector<HTMLElement>('#studio-split-container');
  const handle = element.querySelector<HTMLElement>('#splitter-studio-split');
  const source = element.querySelector<HTMLElement>('#studio-pane-source');
  const preview = element.querySelector<HTMLElement>('#studio-pane-preview');
  if (splitContainer && handle && source && preview) {
    const ratios = [0.5, 0.5];
    mountSplitter({
      handle, container: splitContainer, panes: [source, preview], index: 0,
      direction: 'horizontal', ratios, defaults: [0.5, 0.5],
      limits: [[0.25, 0.75], [0.25, 0.75]], labels: ['Source', 'Preview'],
      apply: next => {
        source.style.width = `${next[0] * 100}%`;
        preview.style.width = `${next[1] * 100}%`;
      },
    });
    source.style.width = '50%';
    preview.style.width = '50%';
  }
  return element;
}
