import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export interface DesktopStatus {
  available: boolean;
}

export type DesktopSandboxKind = 'docker' | 'vm' | 'vnc';

export interface DesktopSandbox {
  id: string;
  status: 'creating' | 'running' | 'stopping' | 'error';
  seat: string;
  vncUrl: string;
  proxyUrl: string;
  assetPath: string;
  driver: 'human' | 'ai' | null;
  /** Runtime family, when the daemon reports it (mobile parity). */
  kind?: DesktopSandboxKind;
  label?: string;
}

export interface DesktopInputResult {
  ok: boolean;
  error?: string;
  driver?: 'human' | 'ai' | null;
}

export interface DesktopConnectProfile {
  connectionId?: string;
  kind?: DesktopSandboxKind;
  purpose?: string;
  repo?: string;
  directory?: string;
  workspace?: 'vm';
  envProfile?: Record<string, string>;
}

export interface DesktopClient {
  status(): DesktopStatus;
  sandboxes(connectionId?: string): Promise<DesktopSandbox[]>;
  connect(profile: DesktopConnectProfile): Promise<DesktopSandbox | null>;
  /** The driver after the request: null means the daemon refused or is absent. */
  driver(id: string, driver: 'human' | 'ai' | 'none'): Promise<'human' | 'ai' | 'none' | null>;
  input(id: string, action: Record<string, unknown>, driver: 'human' | 'ai'): Promise<DesktopInputResult>;
  snapshot(id: string, name: string): Promise<boolean>;
  restore(id: string, name: string): Promise<boolean>;
  detach(id: string): Promise<boolean>;
}

const SAFE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

const unavailable = (): DesktopStatus => ({ available: false });
const invalid = (): DesktopInputResult => ({ ok: false, error: 'invalid desktop input' });
const DEFAULT_TIMEOUT_MS = 8000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sandboxFrom(value: unknown): DesktopSandbox | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.seat !== 'string' ||
      typeof value.vncUrl !== 'string' || typeof value.proxyUrl !== 'string') return null;
  const status = value.status;
  if (status !== 'creating' && status !== 'running' && status !== 'stopping' && status !== 'error') return null;
  const driver = value.driver === 'human' || value.driver === 'ai' ? value.driver : null;
  const kind = value.kind === 'docker' || value.kind === 'vm' || value.kind === 'vnc' ? value.kind : undefined;
  return {
    id: value.id,
    status,
    seat: value.seat,
    vncUrl: value.vncUrl,
    proxyUrl: value.proxyUrl,
    assetPath: typeof value.assetPath === 'string' ? value.assetPath : './novnc/',
    driver,
    ...(kind ? { kind } : {}),
    ...(typeof value.label === 'string' && value.label ? { label: value.label } : {}),
  };
}

const offlineClient = (): DesktopClient => ({
  status: unavailable,
  async sandboxes() { return []; },
  async connect() { return null; },
  async driver() { return null; },
  async input() { return invalid(); },
  async snapshot() { return false; },
  async restore() { return false; },
  async detach() { return false; },
});

/** Browser seam for F10 desktop sandboxes. No address lives in src/. */
export function createDesktopClient(
  config: DaemonConfig | null | undefined,
  daemon: DaemonClient,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): DesktopClient {
  const rawBase = typeof config?.baseUrl === 'string' ? config.baseUrl.trim() : '';
  const baseUrl = rawBase.replace(/\/+$/, '');
  if (config?.enabled !== true || !baseUrl || !daemon.status().available ||
      !daemon.status().capabilities.includes('desktop')) {
    return offlineClient();
  }
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(`${baseUrl}${path}`, { ...init, signal: controller.signal });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    status: () => ({ available: true }),
    async sandboxes(connectionId?: string) {
      const query = connectionId ? `?connection=${encodeURIComponent(connectionId)}` : '';
      const payload = await request(`/api/desktop/sandboxes${query}`);
      if (!isRecord(payload) || !Array.isArray(payload.sandboxes)) return [];
      return payload.sandboxes.map(sandboxFrom).filter((item): item is DesktopSandbox => item !== null);
    },
    async connect(profile: DesktopConnectProfile) {
      const payload = await request('/api/desktop/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(profile),
      });
      if (!isRecord(payload) || !Array.isArray(payload.sandboxes)) return null;
      return payload.sandboxes.map(sandboxFrom).find((item): item is DesktopSandbox => item !== null) ?? null;
    },
    async driver(id, driver) {
      if (!SAFE_NAME.test(id)) return null;
      const payload = await request(`/api/desktop/${encodeURIComponent(id)}/driver`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ driver }),
      });
      if (!isRecord(payload) || payload.ok !== true) return null;
      if (payload.driver === 'human' || payload.driver === 'ai') return payload.driver;
      return 'none';
    },
    async input(id, action, driver) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !isRecord(action)) return invalid();
      const payload = await request(`/api/desktop/${encodeURIComponent(id)}/input`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ driver, action }),
      });
      if (!isRecord(payload) || typeof payload.ok !== 'boolean') return invalid();
      const result: DesktopInputResult = { ok: payload.ok };
      if (typeof payload.error === 'string') result.error = payload.error;
      if (payload.driver === 'human' || payload.driver === 'ai') result.driver = payload.driver;
      else if (payload.driver === null) result.driver = null;
      return result;
    },
    async snapshot(id, name) {
      return lifecycle('/snapshot', id, name);
    },
    async restore(id, name) {
      return lifecycle('/restore', id, name);
    },
    async detach(id) {
      if (!SAFE_NAME.test(id)) return false;
      const payload = await request(`/api/desktop/${encodeURIComponent(id)}/detach`, { method: 'POST' });
      return isRecord(payload) && payload.ok === true;
    },
  };

  async function lifecycle(path: string, id: string, name: string): Promise<boolean> {
    if (!SAFE_NAME.test(id) || !SAFE_NAME.test(name)) return false;
    const payload = await request(`/api/desktop/${encodeURIComponent(id)}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    return isRecord(payload) && payload.ok === true;
  }
}

let client: DesktopClient = offlineClient();
export const getDesktopClient = (): DesktopClient => client;
export function setDesktopClient(value: DesktopClient): void { client = value; }
