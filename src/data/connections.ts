import type { ConnectionEntry, ConnectionType, ConnectionsConfig } from '../types.ts';

export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100, 200] as const;
export const CONNECTION_TYPES: readonly ConnectionType[] = ['local', 'tunnel', 'cloud'];

export const CONNECTIONS_DEFAULTS: ConnectionsConfig = {
  entries: [],
  pageSize: 25,
};

export function clampPageSize(value: unknown): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : CONNECTIONS_DEFAULTS.pageSize;
  return PAGE_SIZE_OPTIONS.reduce((best, option) =>
    Math.abs(option - number) < Math.abs(best - number) ? option : best, PAGE_SIZE_OPTIONS[0]);
}

function normalizeType(value: unknown): ConnectionType {
  return CONNECTION_TYPES.find(type => type === value) ?? 'local';
}

function normalizeEntry(value: unknown, index: number): ConnectionEntry | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!url || !name) return null;
  return {
    id: typeof input.id === 'string' && input.id ? input.id : `connection-${index + 1}`,
    name,
    url,
    type: normalizeType(input.type),
    ...(typeof input.directory === 'string' && input.directory.trim()
      ? { directory: input.directory.trim() } : {}),
    ...(typeof input.lastConnected === 'string' && input.lastConnected
      ? { lastConnected: input.lastConnected } : {}),
    ...(input.active === true ? { active: true } : {}),
  };
}

/** Keep the first active entry only; a directory has one live server at a time. */
export function normalizeConnections(value: unknown): ConnectionsConfig {
  const input = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const raw = Array.isArray(input.entries) ? input.entries : [];
  const entries = raw.map(normalizeEntry).filter((entry): entry is ConnectionEntry => entry !== null);
  let seenActive = false;
  for (const entry of entries) {
    if (entry.active && !seenActive) seenActive = true;
    else if (entry.active) delete entry.active;
  }
  if (entries.length > 0 && !seenActive) entries[0].active = true;
  return { entries, pageSize: clampPageSize(input.pageSize) };
}

export interface ConnectionDraft {
  name: string;
  url: string;
  type?: ConnectionType;
  directory?: string;
}

export function validateConnection(draft: ConnectionDraft): string | null {
  if (!draft.name.trim()) return 'Name is required.';
  if (!draft.url.trim()) return 'Server URL is required.';
  try {
    const url = new URL(draft.url.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Use an http(s) server URL.';
  } catch {
    return 'Enter a valid server URL.';
  }
  return null;
}

function newId(idFactory?: () => string): string {
  if (idFactory) return idFactory();
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  return `connection-${Date.now().toString(36)}`;
}

export function addConnection(
  config: ConnectionsConfig,
  draft: ConnectionDraft,
  options: { idFactory?: () => string; activate?: boolean; now?: string } = {},
): ConnectionsConfig {
  const entry: ConnectionEntry = {
    id: newId(options.idFactory),
    name: draft.name.trim(),
    url: draft.url.trim().replace(/\/+$/, ''),
    type: draft.type ?? 'local',
    ...(draft.directory?.trim() ? { directory: draft.directory.trim() } : {}),
    ...(options.now ? { lastConnected: options.now } : {}),
  };
  const shouldActivate = options.activate ?? config.entries.length === 0;
  const entries = shouldActivate
    ? [...config.entries.map(item => ({ ...item, active: false })), { ...entry, active: true }]
    : [...config.entries, entry];
  return { ...config, entries };
}

export function updateConnection(
  config: ConnectionsConfig,
  id: string,
  patch: Partial<ConnectionDraft>,
): ConnectionsConfig {
  const entries = config.entries.map(entry => entry.id === id
    ? {
        ...entry,
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.url !== undefined ? { url: patch.url.trim().replace(/\/+$/, '') } : {}),
        ...(patch.type !== undefined ? { type: patch.type } : {}),
        ...(patch.directory !== undefined ? { directory: patch.directory.trim() || undefined } : {}),
      }
    : entry);
  return { ...config, entries };
}

export function removeConnection(config: ConnectionsConfig, id: string): ConnectionsConfig {
  const wasActive = config.entries.find(entry => entry.id === id)?.active === true;
  const entries = config.entries.filter(entry => entry.id !== id);
  if (wasActive && entries.length > 0) entries[0] = { ...entries[0], active: true };
  return { ...config, entries };
}

export function activateConnection(config: ConnectionsConfig, id: string): ConnectionsConfig {
  return {
    ...config,
    entries: config.entries.map(entry => ({ ...entry, active: entry.id === id })),
  };
}

export function activeConnection(config: ConnectionsConfig): ConnectionEntry | undefined {
  return config.entries.find(entry => entry.active);
}

/** An activated connection is the desktop daemon seam, so keep the two in sync. */
export function connectionDaemonPatch(entry: ConnectionEntry): { baseUrl: string; enabled: boolean } {
  return { baseUrl: entry.url, enabled: true };
}
