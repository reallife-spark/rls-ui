import assert from 'node:assert/strict';
import test from 'node:test';

import { createDesktopClient } from '../src/data/desktop-client.ts';
import type { DaemonClient } from '../src/data/daemon.ts';
import type { DaemonConfig } from '../src/types.ts';

const daemon = (capabilities: string[]): DaemonClient => ({
  status: () => ({ available: true, version: '1', capabilities }),
  async probe() { return this.status(); },
});
const config = (enabled: boolean, baseUrl = 'http://127.0.0.1:8787'): DaemonConfig => ({ enabled, baseUrl });
const sandbox = {
  id: 'desk-1', status: 'running', seat: 'desk-1', vncUrl: 'ws://127.0.0.1:5901',
  proxyUrl: 'http://127.0.0.1:8787/ws/desktop/desk-1', assetPath: './novnc/', driver: null,
};

test('desktop client makes no request when daemon, baseUrl or capability is absent', async () => {
  let calls = 0;
  const doFetch = (async () => { calls++; return new Response('{}'); }) as typeof fetch;
  for (const client of [
    createDesktopClient(config(false), daemon(['desktop']), { fetch: doFetch }),
    createDesktopClient(config(true, ''), daemon(['desktop']), { fetch: doFetch }),
    createDesktopClient(config(true), daemon(['files']), { fetch: doFetch }),
  ]) {
    assert.equal(client.status().available, false);
    assert.deepEqual(await client.sandboxes(), []);
    assert.equal((await client.input('desk-1', { type: 'key' }, 'ai')).ok, false);
    assert.equal(await client.snapshot('desk-1', 'before'), false);
    assert.equal(await client.restore('desk-1', 'before'), false);
    assert.equal(await client.detach('desk-1'), false);
  }
  assert.equal(calls, 0);
});

test('desktop client reads sandboxes and sends attributed input', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/api/desktop/sandboxes')) {
      return new Response(JSON.stringify({ sandboxes: [sandbox] }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, driver: 'human' }), { status: 200 });
  }) as typeof fetch;
  const client = createDesktopClient(config(true), daemon(['desktop']), { fetch: doFetch });
  assert.equal(client.status().available, true);
  assert.deepEqual(await client.sandboxes(), [sandbox]);
  const result = await client.input('desk-1', { type: 'key', key: 'Enter' }, 'human');
  assert.deepEqual(result, { ok: true, driver: 'human' });
  assert.equal(calls[0].url, 'http://127.0.0.1:8787/api/desktop/sandboxes');
  assert.equal(calls[1].url, 'http://127.0.0.1:8787/api/desktop/desk-1/input');
  assert.equal(calls[1].init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { driver: 'human', action: { type: 'key', key: 'Enter' } });
});

test('desktop client names snapshots, restores them and detaches through the daemon seam', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  const client = createDesktopClient(config(true), daemon(['desktop']), { fetch: doFetch });
  assert.equal(await client.snapshot('desk-1', 'before-edit'), true);
  assert.equal(await client.restore('desk-1', 'before-edit'), true);
  assert.equal(await client.detach('desk-1'), true);

  assert.equal(calls[0].url, 'http://127.0.0.1:8787/api/desktop/desk-1/snapshot');
  assert.equal(calls[0].init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { name: 'before-edit' });
  assert.equal(calls[1].url, 'http://127.0.0.1:8787/api/desktop/desk-1/restore');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { name: 'before-edit' });
  assert.equal(calls[2].url, 'http://127.0.0.1:8787/api/desktop/desk-1/detach');
  assert.equal(calls[2].init?.method, 'POST');
});

test('desktop client rejects unsafe ids and snapshot names locally', async () => {
  let calls = 0;
  const doFetch = (async () => { calls++; return new Response('{}'); }) as typeof fetch;
  const client = createDesktopClient(config(true), daemon(['desktop']), { fetch: doFetch });
  assert.equal(await client.snapshot('../escape', 'ok'), false);
  assert.equal(await client.restore('desk-1', '../escape'), false);
  assert.equal(await client.snapshot('desk-1', ''), false);
  assert.equal(await client.detach('desk 1'), false);
  assert.equal(calls, 0);
});

test('desktop client rejects unsafe input locally', async () => {
  let calls = 0;
  const doFetch = (async () => { calls++; return new Response('{}'); }) as typeof fetch;
  const client = createDesktopClient(config(true), daemon(['desktop']), { fetch: doFetch });
  assert.equal((await client.input('../escape', {}, 'ai')).ok, false);
  assert.equal((await client.input('desk-1', null as unknown as Record<string, unknown>, 'ai')).ok, false);
  assert.equal(calls, 0);
});

test('desktop client treats a failed probe as offline without throwing', async () => {
  const doFetch = (async () => { throw new Error('offline'); }) as typeof fetch;
  const client = createDesktopClient(config(true), daemon(['desktop']), { fetch: doFetch });
  assert.deepEqual(await client.sandboxes(), []);
  assert.equal((await client.input('desk-1', { type: 'key' }, 'ai')).ok, false);
});
