import { REPOSITORIES, type FileNode } from './repositories.ts';
import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export interface RepoInfo {
  id: string;
  label: string;
  cwd: string;
  root: string;
}

export interface RepoChange {
  type: 'repo:changed' | 'tree:updated';
  repo: string;
  path?: string;
}

/** One daemon directory level. */
export interface DirEntry {
  name: string;
  type: 'file' | 'folder';
  path: string;
  link?: string;
}

export interface DirListing {
  path: string;
  entries: DirEntry[];
  truncated: boolean;
}

export interface RepoProvider {
  /** True when reads hit the daemon; false for the checked-in mock registry. */
  readonly live: boolean;
  list(): Promise<RepoInfo[]>;
  tree(id: string): Promise<FileNode[]>;
  dir(id: string, path: string): Promise<DirListing>;
  subscribe(handler: (change: RepoChange) => void): () => void;
}

export interface LiveRepoOptions {
  fetch?: typeof fetch;
  WebSocketCtor?: typeof WebSocket;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 800;
const RECONNECT_MS = 1500;

/** Assign stable repo-relative paths without mutating the mock registry. */
export function withPaths(nodes: FileNode[], parent = '', expanded?: ReadonlySet<string>): FileNode[] {
  return nodes.map(node => {
    const path = parent ? `${parent}/${node.name}` : node.name;
    const isExpanded = node.expanded ?? expanded?.has(path);
    return {
      ...node,
      path,
      ...(isExpanded === undefined ? {} : { expanded: isExpanded }),
      ...(node.children ? { children: withPaths(node.children, path, expanded) } : {}),
    };
  });
}

export function findNodeByPath(nodes: FileNode[], path: string): FileNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    if (node.children) {
      const found = findNodeByPath(node.children, path);
      if (found) return found;
    }
  }
  return null;
}

function isRepoInfo(value: unknown): value is RepoInfo {
  if (!value || typeof value !== 'object') return false;
  const repo = value as Record<string, unknown>;
  return typeof repo.id === 'string' && typeof repo.cwd === 'string' && typeof repo.root === 'string';
}

function isFileNode(value: unknown): value is FileNode {
  if (!value || typeof value !== 'object') return false;
  const node = value as Record<string, unknown>;
  if (typeof node.name !== 'string' || (node.type !== 'file' && node.type !== 'folder')) return false;
  if (node.path !== undefined && typeof node.path !== 'string') return false;
  return node.children === undefined ||
    (Array.isArray(node.children) && node.children.every(isFileNode));
}

function isDirEntry(value: unknown): value is DirEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.name === 'string' && entry.name !== '' &&
    (entry.type === 'file' || entry.type === 'folder') &&
    typeof entry.path === 'string' && entry.path !== '' &&
    (entry.link === undefined || typeof entry.link === 'string');
}

/** Parse the daemon's one-level listing; a bare array is accepted for rollback. */
export function parseDirListing(payload: unknown): DirListing | null {
  if (Array.isArray(payload)) {
    const entries = payload.filter(isDirEntry);
    return { path: '', entries, truncated: false };
  }
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.entries)) return null;
  return {
    path: typeof record.path === 'string' ? record.path : '',
    entries: record.entries.filter(isDirEntry),
    truncated: record.truncated === true,
  };
}

function dirEntry(node: FileNode): DirEntry {
  return {
    name: node.name,
    type: node.type,
    path: node.path || node.name,
    ...(node.link ? { link: node.link } : {}),
  };
}

/** Walk the checked-in tree for the mock `/dir` equivalent. */
function mockDir(tree: FileNode[], path: string): DirListing {
  const rooted = withPaths(tree);
  if (!path) return { path: '', entries: rooted.map(dirEntry), truncated: false };
  const node = findNodeByPath(rooted, path);
  if (!node || node.type !== 'folder') return { path, entries: [], truncated: false };
  return { path, entries: (node.children || []).map(dirEntry), truncated: false };
}

/** Offline fallback: the checked-in registry, with paths derived from its shape. */
export function createMockRepoProvider(): RepoProvider {
  return {
    live: false,
    async list() {
      return Object.entries(REPOSITORIES).map(([id, repo]) => ({
        id, label: repo.label, cwd: repo.cwd, root: repo.cwd,
      }));
    },
    async tree(id) {
      return withPaths(REPOSITORIES[id]?.tree || []);
    },
    async dir(id, path) {
      return mockDir(REPOSITORIES[id]?.tree || [], path);
    },
    subscribe() {
      return () => {};
    },
  };
}

/** Daemon-backed registry, path-keyed tree and fsnotify event stream. */
export function createLiveRepoProvider(baseUrl: string, options: LiveRepoOptions = {}): RepoProvider {
  const doFetch = options.fetch ?? fetch;
  const SocketCtor = options.WebSocketCtor ?? WebSocket;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const origin = baseUrl.trim().replace(/\/+$/, '');
  const wsUrl = `${origin.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')}/ws/files`;

  async function readValue(url: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`daemon responded ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function getJSON<T>(url: string, valid: (value: unknown) => value is T): Promise<T> {
    const value = await readValue(url);
    if (!valid(value)) throw new Error('unexpected daemon payload');
    return value;
  }

  return {
    live: true,
    list() {
      return getJSON(`${origin}/api/repos`, (value): value is RepoInfo[] =>
        Array.isArray(value) && value.every(isRepoInfo));
    },
    tree(id) {
      return getJSON(`${origin}/api/repos/${encodeURIComponent(id)}/tree`, (value): value is FileNode[] =>
        Array.isArray(value) && value.every(isFileNode));
    },
    async dir(id, path) {
      const query = path ? `?path=${encodeURIComponent(path)}` : '';
      const value = await readValue(`${origin}/api/repos/${encodeURIComponent(id)}/dir${query}`);
      const listing = parseDirListing(value);
      if (!listing) throw new Error('unexpected daemon payload');
      return listing;
    },
    subscribe(handler) {
      let closed = false;
      let socket: WebSocket | null = null;
      let retry: ReturnType<typeof setTimeout> | null = null;

      const connect = () => {
        if (closed) return;
        try {
          socket = new SocketCtor(wsUrl);
        } catch {
          schedule();
          return;
        }
        socket.onmessage = event => {
          try {
            const value: unknown = JSON.parse(String(event.data));
            if (!value || typeof value !== 'object') return;
            const change = value as RepoChange;
            if ((change.type === 'repo:changed' || change.type === 'tree:updated') && typeof change.repo === 'string') {
              handler(change);
            }
          } catch {
            // Ignore malformed frames; the next event can still refresh.
          }
        };
        socket.onclose = () => {
          socket = null;
          schedule();
        };
      };
      const schedule = () => {
        if (closed || retry) return;
        retry = setTimeout(() => { retry = null; connect(); }, RECONNECT_MS);
      };

      connect();
      return () => {
        closed = true;
        if (retry) clearTimeout(retry);
        socket?.close();
      };
    },
  };
}

/** Chooses live or mock once, then falls back per operation on daemon errors. */
export function createRepoProvider(
  config: DaemonConfig | null | undefined,
  daemon: DaemonClient,
  options: LiveRepoOptions = {},
): RepoProvider {
  const mock = createMockRepoProvider();
  const status = daemon.status();
  const baseUrl = typeof config?.baseUrl === 'string' ? config.baseUrl.trim().replace(/\/+$/, '') : '';
  if (!status.available || !status.capabilities.includes('files') || !baseUrl) return mock;

  const live = createLiveRepoProvider(baseUrl, options);
  let registry: RepoInfo[] | null = null;
  const listLive = async (): Promise<RepoInfo[]> => {
    if (!registry) registry = await live.list();
    return registry;
  };

  return {
    live: true,
    async list() {
      try {
        return await listLive();
      } catch {
        return mock.list();
      }
    },
    async tree(id) {
      try {
        const repos = await listLive();
        if (!repos.some(repo => repo.id === id)) return mock.tree(id);
        return await live.tree(id);
      } catch {
        return mock.tree(id);
      }
    },
    async dir(id, path) {
      const repos = await listLive();
      if (!repos.some(repo => repo.id === id)) return mock.dir(id, path);
      // A live read failure must stay an error so the pane can offer a retry
      // instead of silently rendering an empty (wrong) directory.
      return live.dir(id, path);
    },
    subscribe(handler) {
      return live.subscribe(handler);
    },
  };
}
