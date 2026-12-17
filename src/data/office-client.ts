import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export type OfficeWriteAction = 'create' | 'append';
export type OfficeWriteChannel = 'api' | 'visual' | 'wopi';

export interface OfficeWriteActor {
  kind: 'human' | 'ai';
  id: string;
  displayName: string;
  session?: string;
}

export interface OfficeWriteOptions {
  actor?: OfficeWriteActor;
  channel?: OfficeWriteChannel;
}

export interface OfficeStatus {
  available: boolean;
}

export interface OfficeWriteResult {
  ok: boolean;
  locked?: boolean;
  error?: string;
  status?: string;
  name?: string;
  editorUrl?: string;
  beforeHash?: string | null;
  afterHash?: string | null;
}

export interface OfficeClient {
  status(): OfficeStatus;
  write(action: OfficeWriteAction, name: string, text: string, options?: OfficeWriteOptions): Promise<OfficeWriteResult>;
}

const OFFICE_UNAVAILABLE = 'Office bridge is unavailable — configure the daemon and office host in Settings';
// The daemon caps Python at 25s; the browser waits longer so a bridge error is
// rendered as a result instead of an abort losing the write outcome.
const DEFAULT_TIMEOUT_MS = 35000;

const unavailableStatus = (): OfficeStatus => ({ available: false });
const offlineResult = (): OfficeWriteResult => ({ ok: false, error: OFFICE_UNAVAILABLE });

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Offline client: no network is attempted until the daemon negotiates office. */
const offlineClient = (): OfficeClient => ({
  status: unavailableStatus,
  async write() { return offlineResult(); },
});

/** Browser side of F09: writes go to the daemon, never to a hardcoded WOPI host. */
export function createOfficeClient(
  config: DaemonConfig | null | undefined,
  daemon: DaemonClient,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): OfficeClient {
  const daemonStatus = daemon.status();
  const rawBase = typeof config?.baseUrl === 'string' ? config.baseUrl.trim() : '';
  const baseUrl = rawBase.replace(/\/+$/, '');
  if (config?.enabled !== true || !baseUrl || !daemonStatus.available ||
      !daemonStatus.capabilities.includes('office')) {
    return offlineClient();
  }
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    status: () => ({ available: true }),
    async write(action, name, text, options) {
      const path = action === 'create'
        ? '/api/office/create'
        : `/api/office/${encodeURIComponent(name)}/append`;
      const body = {
        ...(action === 'create' ? { name } : {}),
        text,
        ...(options?.actor ? { actor: options.actor } : {}),
        ...(options?.channel ? { channel: options.channel } : {}),
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await doFetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const payload: unknown = await response.json().catch(() => null);
        if (!isRecord(payload)) {
          return { ok: false, error: `office write failed (HTTP ${response.status})` };
        }
        const result: OfficeWriteResult = {
          ok: response.ok && payload.ok === true,
          locked: payload.locked === true,
          error: typeof payload.error === 'string' ? payload.error : undefined,
          status: typeof payload.status === 'string' ? payload.status : undefined,
          name: typeof payload.name === 'string' ? payload.name : undefined,
          editorUrl: typeof payload.editorUrl === 'string' ? payload.editorUrl : undefined,
          beforeHash: typeof payload.beforeHash === 'string' ? payload.beforeHash : null,
          afterHash: typeof payload.afterHash === 'string' ? payload.afterHash : null,
        };
        if (!result.ok && !result.error) result.error = `office write failed (HTTP ${response.status})`;
        return result;
      } catch (error) {
        return { ok: false, error: `office write failed: ${error instanceof Error ? error.message : String(error)}` };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

let client: OfficeClient = offlineClient();
export const getOfficeClient = (): OfficeClient => client;
export function setOfficeClient(value: OfficeClient): void { client = value; }
