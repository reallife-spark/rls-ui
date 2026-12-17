import assert from 'node:assert/strict';
import test from 'node:test';

import { createVisualSeatClient } from '../src/data/visual-seat-client.ts';
import type { DaemonClient } from '../src/data/daemon.ts';
import type { DaemonConfig } from '../src/types.ts';

const daemon = (capabilities: string[]): DaemonClient => ({
  status: () => ({ available: true, version: '1', capabilities }),
  async probe() { return this.status(); },
});
const config = (enabled: boolean, baseUrl = 'http://127.0.0.1:8787'): DaemonConfig => ({ enabled, baseUrl });

test('visual seat client makes no request when daemon, baseUrl or capability is absent', async () => {
  let calls = 0;
  const doFetch = (async () => { calls++; return new Response('{}'); }) as typeof fetch;
  for (const client of [
    createVisualSeatClient(config(false), daemon(['visual']), { fetch: doFetch }),
    createVisualSeatClient(config(true, ''), daemon(['visual']), { fetch: doFetch }),
    createVisualSeatClient(config(true), daemon(['desktop']), { fetch: doFetch }),
  ]) {
    assert.equal(client.status().available, false);
    assert.equal(await client.state(), null);
    assert.equal(await client.attach('http://127.0.0.1:8080/doc'), false);
    assert.equal(await client.frame(), null);
    assert.equal(await client.input({ type: 'keyDown', key: 'a' }), false);
  }
  assert.equal(calls, 0);
});

test('visual seat client attaches, frames, inputs and detaches over the daemon seam', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/api/visual/seat')) {
      return new Response(JSON.stringify({ available: true, attached: true, url: 'http://127.0.0.1:8080/doc' }), { status: 200 });
    }
    if (url.endsWith('/api/visual/seat/frame')) {
      return new Response('png-bytes', { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  const client = createVisualSeatClient(config(true), daemon(['visual']), { fetch: doFetch });
  assert.equal(client.status().available, true);
  const state = await client.state();
  assert.equal(state?.attached, true);
  assert.equal(state?.url, 'http://127.0.0.1:8080/doc');
  assert.equal(await client.attach('http://127.0.0.1:8080/doc'), true);
  assert.deepEqual(new Uint8Array((await client.frame()) ?? []), new TextEncoder().encode('png-bytes'));
  assert.equal(await client.input({ type: 'mousePressed', x: 3, y: 4 }), true);
  assert.equal(await client.detach(), true);

  assert.equal(calls[0].url, 'http://127.0.0.1:8787/api/visual/seat');
  assert.equal(calls[1].url, 'http://127.0.0.1:8787/api/visual/seat/attach');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { url: 'http://127.0.0.1:8080/doc' });
  assert.deepEqual(JSON.parse(String(calls[3].init?.body)), { type: 'mousePressed', x: 3, y: 4 });
  assert.equal(calls[4].url, 'http://127.0.0.1:8787/api/visual/seat/detach');
});

test('visual seat client rejects a non-loopback editor URL locally', async () => {
  let calls = 0;
  const doFetch = (async () => { calls++; return new Response('{}'); }) as typeof fetch;
  const client = createVisualSeatClient(config(true), daemon(['visual']), { fetch: doFetch });
  assert.equal(await client.attach('https://example.com/doc'), false);
  assert.equal(calls, 0);
});
