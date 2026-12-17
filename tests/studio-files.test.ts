import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createStudioFileProvider,
  createLiveStudioFileProvider,
  getStudioFileProvider,
  onStudioFileProvider,
  setStudioFileProvider,
  type StudioFileProvider,
} from '../src/data/studio-files.ts';
import type { DaemonClient, DaemonStatus } from '../src/data/daemon.ts';
import type { DaemonConfig } from '../src/types.ts';

const enabled: DaemonConfig = { baseUrl: 'http://127.0.0.1:8787/', enabled: true };
const liveStatus: DaemonStatus = {
  available: true, version: '0.1.0', capabilities: ['files', 'graph'],
};
const daemon = (status: DaemonStatus): DaemonClient => ({ status: () => status, probe: async () => status });

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 1;
  closed = 0;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string) { FakeSocket.instances.push(this); }

  message(value: unknown): void { this.onmessage?.({ data: JSON.stringify(value) }); }
  close(): void { this.closed += 1; this.readyState = 3; this.onclose?.(); }
}
const socketCtor = FakeSocket as unknown as typeof WebSocket;

interface FakeResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

const response = (status: number, payload: unknown): FakeResponse => ({
  ok: status >= 200 && status < 300, status,
  json: async () => payload,
});

const file = (content: string, version = 'v1') => ({
  repo: 'home', path: 'docs/index.md', content, version, size: content.length,
});

test('factory stays offline unless the daemon is enabled, capable and well-formed', async () => {
  const cases: Array<[DaemonConfig | null, DaemonStatus]> = [
    [null, liveStatus],
    [{ ...enabled, enabled: false }, liveStatus],
    [{ ...enabled, baseUrl: '  ' }, liveStatus],
    [enabled, { ...liveStatus, available: false }],
    [enabled, { ...liveStatus, capabilities: ['graph'] }],
    [{ ...enabled, baseUrl: 'not a url' }, liveStatus],
  ];
  for (const [config, status] of cases) {
    const provider = createStudioFileProvider(config, daemon(status), { WebSocketCtor: socketCtor });
    assert.equal(provider.live, false);
    assert.equal(await provider.read('home', 'docs/index.md'), null);
    assert.equal(provider.status().live, false);
  }
  assert.equal(FakeSocket.instances.length, 0, 'an offline provider opened a socket');
});

test('live provider reads, writes and forwards a daemon conflict', async () => {
  const calls: Array<{ url: string; method?: string; body?: string }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: typeof init?.body === 'string' ? init.body : undefined });
    if (init?.method === 'POST') return response(409, {
      ok: false, conflict: true, current: file('newer on disk', 'v2'),
    });
    return response(200, file('# Fixture index\n', 'v1'));
  }) as unknown as typeof fetch;
  const provider = createLiveStudioFileProvider('http://127.0.0.1:8787/', { fetch: fetchImpl, WebSocketCtor: socketCtor });

  assert.deepEqual(await provider.read('home', 'docs/index.md'), file('# Fixture index\n', 'v1'));
  assert.equal(calls[0].url, 'http://127.0.0.1:8787/api/files/home/docs/index.md');

  const write = await provider.write('home', 'docs/index.md', 'local text', 'v1');
  assert.equal(write.conflict, true);
  assert.equal(write.current?.content, 'newer on disk');
  assert.deepEqual(JSON.parse(calls[1].body || '{}'), { content: 'local text', baseVersion: 'v1' });
});

test('live provider filters file events and reconnects once on a drop', () => {
  FakeSocket.instances = [];
  const provider = createLiveStudioFileProvider('http://127.0.0.1:8787/', { WebSocketCtor: socketCtor });
  const seen: Array<{ repo: string; path: string }> = [];
  provider.subscribe(change => seen.push(change));

  const socket = FakeSocket.instances[0];
  assert.match(socket.url, /^ws:\/\/127\.0\.0\.1:8787\/ws\/files$/);
  socket.message({ type: 'tree:updated', repo: 'home', path: 'README.md' });
  socket.message({ type: 'repo:changed', repo: 'home', path: 'docs/index.md' });
  socket.message({ type: 'permission.asked', repo: 'other', path: 'secret.md' });
  assert.deepEqual(seen, [
    { repo: 'home', path: 'README.md' },
    { repo: 'home', path: 'docs/index.md' },
  ]);

  socket.onerror?.();
  socket.onclose?.(); // double-fire must not schedule a second reconnect
  assert.equal(provider.status().reconnects, 1);
  assert.equal(socket.closed, 1, 'error did not close the abandoned socket');
});

test('live read returns null on a rejected fetch instead of throwing', async () => {
  const fetchImpl = (async () => { throw new Error('network down'); }) as unknown as typeof fetch;
  const provider = createLiveStudioFileProvider('http://127.0.0.1:8787/', {
    fetch: fetchImpl, WebSocketCtor: socketCtor,
  });
  assert.equal(await provider.read('home', 'docs/index.md'), null);
});

test('provider registry follows a late swap without losing subscribers', () => {
  const original = getStudioFileProvider();
  let notified = 0;
  const off = onStudioFileProvider(() => { notified += 1; });
  const next: StudioFileProvider = createLiveStudioFileProvider('http://127.0.0.1:8787/', { WebSocketCtor: socketCtor });
  setStudioFileProvider(next);
  assert.equal(getStudioFileProvider(), next);
  assert.equal(notified, 1);
  off();
  setStudioFileProvider(original);
  assert.equal(notified, 1, 'unsubscribed listener was still called');
});
