import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export interface VisualSeatState {
  available: boolean;
  attached: boolean;
  url: string;
}

export interface VisualSeatInput {
  type: string;
  x?: number;
  y?: number;
  button?: string;
  key?: string;
  text?: string;
}

export interface VisualSeatClient {
  status(): { available: boolean };
  state(): Promise<VisualSeatState | null>;
  attach(url: string): Promise<boolean>;
  frame(): Promise<Uint8Array | null>;
  input(event: Record<string, unknown>): Promise<boolean>;
  detach(): Promise<boolean>;
}

const unavailable = (): { available: boolean } => ({ available: false });
const DEFAULT_TIMEOUT_MS = 8000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isLoopback(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';
  } catch {
    return false;
  }
}

const offlineClient = (): VisualSeatClient => ({
  status: unavailable,
  async state() { return null; },
  async attach() { return false; },
  async frame() { return null; },
  async input() { return false; },
  async detach() { return false; },
});

/** Browser seam for the daemon-managed headless Collabora seat. No address lives
 *  in src/: the daemon base URL comes from config and the editor URL is checked
 *  against loopback before it is sent. */
export function createVisualSeatClient(
  config: DaemonConfig | null | undefined,
  daemon: DaemonClient,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): VisualSeatClient {
  const rawBase = typeof config?.baseUrl === 'string' ? config.baseUrl.trim() : '';
  const baseUrl = rawBase.replace(/\/+$/, '');
  if (config?.enabled !== true || !baseUrl || !daemon.status().available ||
      !daemon.status().capabilities.includes('visual')) {
    return offlineClient();
  }
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request(path: string, init?: RequestInit): Promise<Response | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(`${baseUrl}${path}`, { ...init, signal: controller.signal });
      return response.ok ? response : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  const post = (path: string, body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  return {
    status: () => ({ available: true }),
    async state() {
      const response = await request('/api/visual/seat');
      if (!response) return null;
      const payload: unknown = await response.json();
      if (!isRecord(payload) || payload.available !== true) return null;
      return {
        available: true,
        attached: payload.attached === true,
        url: typeof payload.url === 'string' ? payload.url : '',
      };
    },
    async attach(url) {
      if (!isLoopback(url)) return false;
      const response = await request('/api/visual/seat/attach', post('/api/visual/seat/attach', { url }));
      return response !== null;
    },
    async frame() {
      const response = await request('/api/visual/seat/frame');
      if (!response || response.headers.get('content-type') !== 'image/png') return null;
      return new Uint8Array(await response.arrayBuffer());
    },
    async input(event) {
      if (!isRecord(event) || typeof event.type !== 'string' || event.type.length === 0) return false;
      if (Object.keys(event).some(key => !['type', 'x', 'y', 'button', 'key', 'text'].includes(key))) return false;
      const response = await request('/api/visual/seat/input', post('/api/visual/seat/input', event));
      return response !== null;
    },
    async detach() {
      const response = await request('/api/visual/seat/detach', post('/api/visual/seat/detach', {}));
      return response !== null;
    },
  };
}

let client: VisualSeatClient = offlineClient();
export const getVisualSeatClient = (): VisualSeatClient => client;
export function setVisualSeatClient(value: VisualSeatClient): void { client = value; }
