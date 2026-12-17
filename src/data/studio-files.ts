import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export interface StudioFile {
  repo: string;
  path: string;
  content: string;
  version: string;
  size: number;
}

export interface StudioFileChange {
  repo: string;
  path: string;
}

export interface StudioWriteResult {
  ok: boolean;
  conflict: boolean;
  file?: StudioFile;
  current?: StudioFile;
  error?: string;
}

export interface StudioFileStatus {
  live: boolean;
  available: boolean;
  reconnects: number;
}

export interface StudioFileProvider {
  readonly live: boolean;
  read(repo: string, path: string): Promise<StudioFile | null>;
  write(repo: string, path: string, content: string, baseVersion: string): Promise<StudioWriteResult>;
  subscribe(handler: (change: StudioFileChange) => void): () => void;
  status(): StudioFileStatus;
}

export interface StudioFileOptions {
  fetch?: typeof fetch;
  WebSocketCtor?: typeof WebSocket;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 800;
const RECONNECT_MS = 1500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

function isStudioFile(value: unknown): value is StudioFile {
  return isRecord(value) && typeof value.repo === 'string' && typeof value.path === 'string' &&
    typeof value.content === 'string' && typeof value.version === 'string' &&
    typeof value.size === 'number';
}

function isWriteResult(value: unknown): value is StudioWriteResult {
  return isRecord(value) && typeof value.ok === 'boolean' && typeof value.conflict === 'boolean' &&
    (value.file === undefined || isStudioFile(value.file)) &&
    (value.current === undefined || isStudioFile(value.current)) &&
    (value.error === undefined || typeof value.error === 'string');
}

function encodePath(rel: string): string {
  return rel.split('/').map(encodeURIComponent).join('/');
}

/** Offline behaviour: no file binding, no socket, no writes. */
export function createSimulatedStudioFileProvider(): StudioFileProvider {
  return {
    live: false,
    async read() { return null; },
    async write() { return { ok: true, conflict: false }; },
    subscribe() { return () => {}; },
    status: () => ({ live: false, available: false, reconnects: 0 }),
  };
}

/** Daemon-backed text files and the shared /ws/files change stream. */
export function createLiveStudioFileProvider(baseUrl: string, options: StudioFileOptions = {}): StudioFileProvider {
  const doFetch = options.fetch ?? fetch;
  const SocketCtor = options.WebSocketCtor ?? WebSocket;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const origin = baseUrl.trim().replace(/\/+$/, '');
  const wsUrl = origin.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:') + '/ws/files';
  let reconnects = 0;

  const fileUrl = (repo: string, rel: string): string =>
    `${origin}/api/files/${encodeURIComponent(repo)}/${encodePath(rel)}`;

  const requestJSON = async (url: string, init?: RequestInit): Promise<{ status: number; value: unknown }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(url, { ...init, signal: controller.signal });
      const value: unknown = await response.json().catch(() => null);
      return { status: response.status, value };
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    live: true,
    async read(repo, rel) {
      try {
        const { status, value } = await requestJSON(fileUrl(repo, rel));
        return status === 200 && isStudioFile(value) ? value : null;
      } catch {
        // A transient fetch failure must not surface as an unhandled rejection
        // from the void loadFile/onExternalChange call sites; the next watcher
        // event will retry the read.
        return null;
      }
    },
    async write(repo, rel, content, baseVersion) {
      try {
        const { status, value } = await requestJSON(fileUrl(repo, rel), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content, baseVersion }),
        });
        if (!isWriteResult(value)) {
          return { ok: false, conflict: false, error: `daemon responded ${status}` };
        }
        return value;
      } catch (error) {
        return { ok: false, conflict: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    subscribe(handler) {
      let closed = false;
      let socket: WebSocket | null = null;
      let retry: ReturnType<typeof setTimeout> | null = null;

      const schedule = () => {
        if (closed || retry) return;
        reconnects += 1;
        retry = setTimeout(() => { retry = null; connect(); }, RECONNECT_MS);
      };
      const connect = () => {
        if (closed) return;
        try {
          socket = new SocketCtor(wsUrl);
        } catch {
          schedule();
          return;
        }
        const current = socket;
        const dropped = () => {
          if (socket !== current) return;
          socket = null;
          if (current.readyState <= 1) current.close();
          schedule();
        };
        current.onmessage = event => {
          try {
            const value: unknown = JSON.parse(String(event.data));
            if (!isRecord(value) || (value.type !== 'repo:changed' && value.type !== 'tree:updated')) return;
            if (typeof value.repo !== 'string' || typeof value.path !== 'string') return;
            handler({ repo: value.repo, path: value.path });
          } catch {
            // Malformed frames are ignoreable; the next change still arrives.
          }
        };
        current.onclose = dropped;
        current.onerror = dropped;
      };

      connect();
      return () => {
        closed = true;
        if (retry) clearTimeout(retry);
        if (socket && socket.readyState <= 1) socket.close();
        socket = null;
      };
    },
    status: () => ({ live: true, available: true, reconnects }),
  };
}

/** Chooses the live provider only when the daemon is enabled and file-capable. */
export function createStudioFileProvider(
  config: DaemonConfig | null | undefined,
  daemon: DaemonClient,
  options: StudioFileOptions = {},
): StudioFileProvider {
  const status = daemon.status();
  const rawBase = typeof config?.baseUrl === 'string' ? config.baseUrl.trim() : '';
  if (config?.enabled !== true || !rawBase || !status.available ||
      !status.capabilities.includes('files')) {
    return createSimulatedStudioFileProvider();
  }
  try {
    const parsed = new URL(rawBase);
    const origin = parsed.origin.replace(/\/+$/, '');
    return createLiveStudioFileProvider(origin, options);
  } catch {
    return createSimulatedStudioFileProvider();
  }
}

let provider: StudioFileProvider = createSimulatedStudioFileProvider();
const providerListeners = new Set<() => void>();

export const getStudioFileProvider = (): StudioFileProvider => provider;

export function setStudioFileProvider(value: StudioFileProvider): void {
  provider = value;
  providerListeners.forEach(listener => listener());
}

/** Lets a mounted Studio view rebind after the late daemon-probe swap. */
export function onStudioFileProvider(handler: () => void): () => void {
  providerListeners.add(handler);
  return () => providerListeners.delete(handler);
}
