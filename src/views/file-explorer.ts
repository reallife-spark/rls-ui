import { fileExplorerMarkup } from './markup.ts';
import { REPOSITORIES, fileExt, type FileNode } from '../data/repositories.ts';
import { rebuildGraphData } from '../data/graph-data.ts';
import { getGraphProvider } from '../data/graph-provider.ts';
import { createRepoProvider, withPaths } from '../data/live-repos.ts';
import { getOpenCodeProvider } from '../data/opencode-client.ts';
import {
  buildVisibleTree, cachedDirPaths, clearDirCache, clearExpandedPaths, findActiveNode, getActiveTree,
  getDirListing, getExpandedPaths, getRepoProvider, getRepoRegistry, setActiveTree,
  setDirError, setDirListing, setExpandedPath, setRepoProvider, setRepoRegistry,
} from '../data/repo-store.ts';
import type { DaemonClient } from '../data/daemon.ts';
import type { DaemonConfig } from '../types.ts';
import { escapeHtml, events, state } from '../state.ts';
import type { ViewContext } from '../types.ts';

let treeContainer: HTMLElement | null = null;
let inspectorBadge: HTMLElement | null = null;
let inspectorContent: HTMLElement | null = null;
let inspectorWired = false;

const NODE_COLORS: Record<string, string> = {
  md: '#bc8cff', ts: '#58a6ff', go: '#3fb950', py: '#d29922', html: '#f78166', json: '#d29922', other: '#8b949e',
};

export function updateInspector(label: string | null): void {
  const badge = document.getElementById('inspector-badge') || inspectorBadge;
  const content = document.getElementById('inspector-content') || inspectorContent;
  if (!badge || !content) return;
  if (!label) {
    badge.textContent = 'NONE';
    content.innerHTML = 'Click a file in the tree or a node in the graph to inspect links &amp; backlinks.';
    return;
  }
  const node = state.focusPath
    ? state.nodes.find(n => n.path === state.focusPath)
    : state.nodes.find(n => n.label === label);
  const out = node ? state.links.filter(l => l.source === node.id).map(l => state.nodes[l.target]?.label).filter(Boolean) : [];
  const incoming = node ? state.links.filter(l => l.target === node.id).map(l => state.nodes[l.source]?.label).filter(Boolean) : [];
  badge.textContent = fileExt(label).toUpperCase();
  const path = state.focusPath || label;
  content.innerHTML = `<div class="text-gh-text font-semibold mb-1">${escapeHtml(label)}</div>` +
    `<div class="mb-1"><span class="text-gh-accent">→ Outgoing (${out.length}):</span> ${out.map(v => escapeHtml(v as string)).join(', ') || 'none'}</div>` +
    `<div><span class="text-gh-coral">← Backlinks (${incoming.length}):</span> ${incoming.map(v => escapeHtml(v as string)).join(', ') || 'none'}</div>` +
    `<button type="button" data-copy-path="${escapeHtml(path)}" class="mt-1.5 px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[10px] text-gh-muted hover:text-gh-text">Copy path</button>`;
  const copy = document.querySelector<HTMLElement>('#file-inspector [data-copy-path]');
  if (copy && !inspectorWired) {
    inspectorWired = true;
    document.getElementById('file-inspector')?.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLElement>('[data-copy-path]');
      if (!button) return;
      const value = button.dataset.copyPath || '';
      void navigator.clipboard?.writeText(value).then(() => {
        button.textContent = 'Copied';
        window.setTimeout(() => { button.textContent = 'Copy path'; }, 1200);
      });
    });
  }
}

/** Drop focus when a live refresh removes the focused path. */
function clearStaleFocus(): void {
  if (!state.focusPath || findActiveNode(state.focusPath)) return;
  state.focusPath = null;
  state.focusFile = null;
  state.selectedNode = null;
  const focus = document.getElementById('opencode-focus-file');
  if (focus) focus.textContent = 'none';
}

/** Focus is keyed by repo-relative path; only the basename is displayed. */
export function focusFile(path: string): void {
  const node = findActiveNode(path);
  const label = node?.name || path.split('/').pop() || path;
  state.focusPath = path;
  state.focusFile = label;
  const focus = document.getElementById('opencode-focus-file');
  if (focus) focus.textContent = label;
  const graphNode = state.nodes.find(n => (n.path || n.label) === path) ||
    (path.includes('/') ? undefined : state.nodes.find(n => n.label === label));
  state.selectedNode = graphNode?.id ?? null;
  updateInspector(label);
  renderFileTree();
  events.emit('graph:refresh');
  events.emit('file:focused', { repo: state.repo, path });
}

export function renderFileTree(): void {
  const container = document.getElementById('file-tree-container') || treeContainer;
  if (!container) return;
  const rows: string[] = [];
  const walk = (items: FileNode[], depth: number) => items.forEach(item => {
    const path = item.path || item.name;
    const pad = 8 + depth * 12;
    const link = item.link ? `<span class="truncate text-[9px] text-gh-muted/70 ml-1" title="link → ${escapeHtml(item.link)}">→ ${escapeHtml(item.link)}</span>` : '';
    if (item.type === 'folder') {
      const marker = item.error ? '!' : item.loading ? '…' : item.expanded ? '▾' : '▸';
      const tone = item.error ? 'text-gh-coral' : item.loading ? 'text-gh-accent' : 'text-gh-muted';
      rows.push(`<div data-folder="${escapeHtml(path)}" data-folder-path="${escapeHtml(path)}" class="flex items-center gap-1 py-0.5 rounded hover:bg-gh-hover cursor-pointer" style="padding-left:${pad}px">` +
        `<span class="${tone} text-[9px] w-3">${marker}</span>` +
        `<span class="text-[10px]">📁</span><span class="truncate text-[11px] text-gh-text">${escapeHtml(item.name)}</span>${link}</div>`);
      if (item.error) {
        rows.push(`<div data-retry-path="${escapeHtml(path)}" class="flex items-center gap-1 py-0.5 rounded hover:bg-gh-hover cursor-pointer text-gh-coral" style="padding-left:${pad + 16}px">` +
          `<span class="text-[10px]">retry load</span></div>`);
      }
      if (item.expanded && item.children) walk(item.children, depth + 1);
      if (item.expanded && item.truncated) {
        rows.push(`<div class="text-[9px] text-gh-amber/80 py-0.5" style="padding-left:${pad + 16}px">listing truncated by the daemon</div>`);
      }
    } else {
      const color = NODE_COLORS[fileExt(item.name)] || NODE_COLORS.other;
      const active = state.focusPath === path;
      rows.push(`<div data-file="${escapeHtml(item.name)}" data-file-path="${escapeHtml(path)}" class="flex items-center gap-1 py-0.5 rounded cursor-pointer ${active ? 'bg-gh-accent/15 text-gh-accent' : 'hover:bg-gh-hover'}" style="padding-left:${pad}px">` +
        `<span class="text-[9px] w-3"></span><span class="w-1.5 h-1.5 rounded-full inline-block shrink-0" style="background:${color}"></span>` +
        `<span class="truncate text-[11px]">${escapeHtml(item.name)}</span>${link}</div>`);
    }
  });
  walk(getActiveTree(), 0);
  container.innerHTML = rows.join('');
}

/** Load one lazy directory level; a failure keeps the previous level intact. */
async function loadDir(id: string, path: string): Promise<boolean> {
  try {
    const listing = await getRepoProvider().dir(id, path);
    setDirListing(id, path, listing);
    return true;
  } catch {
    setDirError(id, path);
    return false;
  }
}

async function loadTreeFor(id: string): Promise<void> {
  const provider = getRepoProvider();
  if (!provider.live) {
    // Offline keeps the full checked-in tree so the mock graph stays complete.
    try {
      setActiveTree(withPaths(await provider.tree(id), '', getExpandedPaths(id)));
    } catch {
      setActiveTree(withPaths(REPOSITORIES[id]?.tree || [], '', getExpandedPaths(id)));
    }
    return;
  }
  const expanded = [...getExpandedPaths(id)];
  await loadDir(id, '');
  await Promise.all(expanded.filter(path => !getDirListing(id, path)).map(path => loadDir(id, path)));
  setActiveTree(buildVisibleTree(id));
}

/** Consume the GraphProvider result, falling back to synthetic data offline. */
export async function refreshGraphFor(id: string): Promise<void> {
  try {
    const parsed = await getGraphProvider().graph(id);
    rebuildGraphData(id, getActiveTree(), parsed);
  } catch {
    rebuildGraphData(id, getActiveTree());
  }
}

function syncRepoSelector(): void {
  const selector = document.getElementById('repo-selector') as HTMLSelectElement | null;
  if (!selector) return;
  getRepoRegistry().forEach(repo => {
    const existing = [...selector.options].find(option => option.value === repo.id);
    if (existing) {
      existing.textContent = repo.label;
      return;
    }
    const option = document.createElement('option');
    option.value = repo.id;
    option.textContent = repo.label;
    selector.appendChild(option);
  });
  if ([...selector.options].some(option => option.value === state.repo)) {
    selector.value = state.repo;
  }
}

export async function switchRepository(id: string): Promise<void> {
  const live = getRepoRegistry().find(repo => repo.id === id);
  if (!live && !REPOSITORIES[id]) return;
  state.repo = id;
  state.focusFile = null;
  state.focusPath = null;
  state.selectedNode = null;
  state.cwd = live?.cwd || REPOSITORIES[id]?.cwd || id;
  const setText = (elementId: string, value: string) => {
    const element = document.getElementById(elementId);
    if (element) element.textContent = value;
  };
  const selector = document.getElementById('repo-selector') as HTMLSelectElement | null;
  if (selector && [...selector.options].some(option => option.value === id)) selector.value = id;
  setText('breadcrumb-path', state.cwd);
  setText('term-cwd-badge', state.cwd);
  setText('terminal-prompt', `raxxar@rls:${state.cwd}$`);
  setText('opencode-cwd', state.cwd);
  setText('opencode-focus-file', 'none');
  void getOpenCodeProvider().ensureSession(state.cwd).catch(() => {});
  if (getRepoProvider().live) clearDirCache(id);
  await loadTreeFor(id);
  await refreshGraphFor(id);
  renderFileTree();
  updateInspector(null);
  events.emit('graph:refresh');
  events.emit('terminal:line', { text: `[repo] scoped workspace to ${state.cwd}`, cls: 'text-gh-purple' });
}

/** Refresh the active tree after an fsnotify event; emit tree:updated for F03+. */
export async function refreshActiveTree(): Promise<void> {
  const id = state.repo;
  if (getRepoProvider().live) {
    // Refetch the root and every level already on screen. One level per
    // request keeps the pane accurate without the old depth-capped snapshot.
    const paths = [...new Set(['', ...cachedDirPaths(id)])];
    await Promise.all(paths.map(path => loadDir(id, path)));
    setActiveTree(buildVisibleTree(id));
  } else {
    await loadTreeFor(id);
  }
  await refreshGraphFor(id);
  clearStaleFocus();
  renderFileTree();
  updateInspector(state.focusFile);
  events.emit('tree:updated');
  events.emit('graph:refresh');
}

/** Installs the live provider once the F01 health probe has resolved. */
export async function initRepoProvider(config: DaemonConfig, daemon: DaemonClient): Promise<void> {
  const provider = createRepoProvider(config, daemon);
  setRepoProvider(provider);
  let switched = false;
  try {
    const repos = await provider.list();
    if (repos.length) setRepoRegistry(repos);
    const preferred = config.activeRepo?.trim();
    if (preferred && preferred !== state.repo && repos.some(repo => repo.id === preferred)) {
      await switchRepository(preferred);
      switched = true;
    }
  } catch {
    // Offline fallback keeps the checked-in registry and its mock trees.
  }
  syncRepoSelector();
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  provider.subscribe(change => {
    if (change.repo && change.repo !== state.repo) return;
    // The daemon emits repo:changed and tree:updated for one write; coalesce them.
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void refreshActiveTree();
    }, 100);
  });
  if (!switched) {
    await loadTreeFor(state.repo);
    renderFileTree();
  }
}

/** Pull the Collabora shared-document index into the office repository. */
export async function loadOfficeManifest(manifestUrl: string): Promise<void> {
  const repo = REPOSITORIES.office;
  if (!manifestUrl) return;
  try {
    const response = await fetch(manifestUrl);
    if (!response.ok) return;
    const data = await response.json() as { files?: string[] };
    repo.tree = (data.files || []).map(name => ({ name, type: 'file' as const }));
    if (state.repo === 'office') {
      setActiveTree(withPaths(repo.tree));
      rebuildGraphData('office');
      renderFileTree();
      events.emit('graph:refresh');
    }
  } catch {
    // The office container is optional; the cockpit works without it.
  }
}

export function createFileExplorer(ctx: ViewContext): HTMLElement {
  const element = document.createElement('section');
  element.id = 'pane-left';
  element.dataset.view = 'file-explorer';
  element.innerHTML = fileExplorerMarkup;
  treeContainer = element.querySelector<HTMLElement>('#file-tree-container');
  inspectorBadge = element.querySelector<HTMLElement>('#inspector-badge');
  inspectorContent = element.querySelector<HTMLElement>('#inspector-content');

  const selector = element.querySelector<HTMLSelectElement>('#repo-selector')!;
  if (!selector.querySelector('option[value="office"]')) {
    const option = document.createElement('option');
    option.value = 'office';
    option.textContent = 'office (Collabora shared)';
    selector.appendChild(option);
  }
  selector.addEventListener('change', event => {
    void switchRepository((event.target as HTMLSelectElement).value);
  });
  element.querySelector('#btn-home-root')!.addEventListener('click', () => { void switchRepository('home'); });
  element.querySelector('#btn-collapse-all')!.addEventListener('click', () => {
    const walk = (items: FileNode[]) => items.forEach(item => {
      if (item.type === 'folder') { item.expanded = false; if (item.children) walk(item.children); }
    });
    clearExpandedPaths(state.repo);
    walk(getActiveTree());
    renderFileTree();
  });
  element.querySelector('#file-tree-container')!.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    const retry = target.closest<HTMLElement>('[data-retry-path]');
    if (retry) {
      const repo = state.repo;
      const path = retry.dataset.retryPath!;
      void (async () => {
        await loadDir(repo, path);
        if (state.repo !== repo) return;
        setActiveTree(buildVisibleTree(repo));
        renderFileTree();
      })();
      return;
    }
    const folder = target.closest<HTMLElement>('[data-folder-path]');
    if (folder) {
      const path = folder.dataset.folderPath!;
      const repo = state.repo;
      const node = findActiveNode(path);
      const open = !(node?.expanded ?? true);
      setExpandedPath(repo, path, open);
      if (getRepoProvider().live) {
        setActiveTree(buildVisibleTree(repo));
      } else if (node) {
        node.expanded = open;
      }
      renderFileTree();
      if (open && getRepoProvider().live && !getDirListing(repo, path)) {
        void (async () => {
          await loadDir(repo, path);
          if (state.repo !== repo) return;
          setActiveTree(buildVisibleTree(repo));
          renderFileTree();
        })();
      }
      return;
    }
    const file = target.closest<HTMLElement>('[data-file-path]');
    if (file) focusFile(file.dataset.filePath!);
  });

  rebuildGraphData(state.repo, getActiveTree());
  renderFileTree();
  void loadOfficeManifest(ctx.config.office.manifestUrl);
  return element;
}
