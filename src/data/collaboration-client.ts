import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export interface CollaborationStatus {
  available: boolean;
}

export interface CollaborationActor {
  kind: 'human' | 'ai';
  id: string;
  displayName: string;
  session?: string;
}

export interface CollaborationSeat extends CollaborationActor {
  target: string;
  token: string;
}

export interface ActivityEntry {
  id: string;
  timestamp: string;
  actor: CollaborationActor;
  channel: 'api' | 'visual' | 'wopi';
  target: { kind: 'document' | 'sandbox'; id: string };
  action: string;
  beforeHash: string | null;
  afterHash: string | null;
}

export interface CollaborationClient {
  status(): CollaborationStatus;
  seats(document: string, session?: string): Promise<CollaborationSeat[]>;
  activity(limit?: number): Promise<ActivityEntry[]>;
}

const unavailable = (): CollaborationStatus => ({ available: false });
const DEFAULT_TIMEOUT_MS = 8000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function actorFrom(value: unknown): CollaborationActor | null {
  if (!isRecord(value) || (value.kind !== 'human' && value.kind !== 'ai')) return null;
  if (typeof value.id !== 'string' || typeof value.displayName !== 'string') return null;
  return {
    kind: value.kind,
    id: value.id,
    displayName: value.displayName,
    session: typeof value.session === 'string' ? value.session : undefined,
  };
}

const offlineClient = (): CollaborationClient => ({
  status: unavailable,
  async seats() { return []; },
  async activity() { return []; },
});

/** Browser seam for F10 seats and the attribution ledger. No address lives in src/. */
export function createCollaborationClient(
  config: DaemonConfig | null | undefined,
  daemon: DaemonClient,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): CollaborationClient {
  const rawBase = typeof config?.baseUrl === 'string' ? config.baseUrl.trim() : '';
  const baseUrl = rawBase.replace(/\/+$/, '');
  if (config?.enabled !== true || !baseUrl || !daemon.status().available ||
      !daemon.status().capabilities.includes('collaboration')) {
    return offlineClient();
  }
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function get(path: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(`${baseUrl}${path}`, { signal: controller.signal });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    status: () => ({ available: true }),
    async seats(document, session) {
      const query = new URLSearchParams({ document });
      if (session) query.set('session', session);
      const payload = await get(`/api/collaboration/seats?${query}`);
      if (!isRecord(payload) || !Array.isArray(payload.seats)) return [];
      const seats: CollaborationSeat[] = [];
      for (const raw of payload.seats) {
        if (!isRecord(raw)) continue;
        const actor = actorFrom(raw);
        if (!actor || typeof raw.target !== 'string' || typeof raw.token !== 'string') continue;
        seats.push({ ...actor, target: raw.target, token: raw.token });
      }
      return seats;
    },
    async activity(limit) {
      const payload = await get(`/api/activity${limit ? `?limit=${encodeURIComponent(String(limit))}` : ''}`);
      if (!isRecord(payload) || !Array.isArray(payload.activity)) return [];
      const entries: ActivityEntry[] = [];
      for (const raw of payload.activity) {
        if (!isRecord(raw)) continue;
        const actor = actorFrom(raw.actor);
        if (!actor || typeof raw.id !== 'string' || typeof raw.timestamp !== 'string' ||
            typeof raw.action !== 'string' || !isRecord(raw.target)) continue;
        entries.push({
          id: raw.id,
          timestamp: raw.timestamp,
          actor,
          channel: raw.channel === 'visual' || raw.channel === 'wopi' ? raw.channel : 'api',
          target: {
            kind: raw.target.kind === 'sandbox' ? 'sandbox' : 'document',
            id: typeof raw.target.id === 'string' ? raw.target.id : '',
          },
          action: raw.action,
          beforeHash: typeof raw.beforeHash === 'string' ? raw.beforeHash : null,
          afterHash: typeof raw.afterHash === 'string' ? raw.afterHash : null,
        });
      }
      return entries;
    },
  };
}

let client: CollaborationClient = offlineClient();
export const getCollaborationClient = (): CollaborationClient => client;
export function setCollaborationClient(value: CollaborationClient): void { client = value; }
