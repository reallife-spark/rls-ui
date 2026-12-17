import assert from 'node:assert/strict';
import test from 'node:test';

import { createDaemonClient, resolveDaemonConfig } from '../src/data/daemon.ts';
import type { DaemonConfig } from '../src/types.ts';

const enabled: DaemonConfig = { baseUrl: 'http://127.0.0.1:8787/', enabled: true };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function jsonFetch(body: unknown, status = 200): typeof fetch {
  return async () => jsonResponse(body, status);
}

test('disabled daemon config never calls fetch and stays unavailable', async () => {
  const fetchMock = async () => { throw new Error('must not fetch'); };
  const client = createDaemonClient({ baseUrl: 'http://127.0.0.1:8787', enabled: false }, { fetch: fetchMock });
  const status = await client.probe();
  assert.deepEqual(status, { available: false, version: '', capabilities: [] });
  assert.deepEqual(client.status(), status);
});

test('enabled daemon with an empty base URL never calls fetch', async () => {
  const fetchMock = async () => { throw new Error('must not fetch'); };
  const client = createDaemonClient({ baseUrl: '', enabled: true }, { fetch: fetchMock });
  assert.equal((await client.probe()).available, false);
});

test('healthy probe normalizes the base URL and exposes version and capabilities', async () => {
  let called = '';
  const fetchMock = async (input: RequestInfo | URL) => {
    called = String(input);
    return jsonResponse({ ok: true, version: '0.1.0', capabilities: ['fs', 'graph'] });
  };
  const client = createDaemonClient(enabled, { fetch: fetchMock as typeof fetch });
  const status = await client.probe();
  assert.equal(called, 'http://127.0.0.1:8787/health');
  assert.deepEqual(status, { available: true, version: '0.1.0', capabilities: ['fs', 'graph'] });
});

test('non-2xx health response means unavailable', async () => {
  const client = createDaemonClient(enabled, { fetch: jsonFetch({ error: 'nope' }, 500) });
  assert.deepEqual(await client.probe(), { available: false, version: '', capabilities: [] });
});

test('malformed health payload means unavailable', async () => {
  const client = createDaemonClient(enabled, { fetch: jsonFetch({ ok: true, version: 1, capabilities: 'fs' }) });
  assert.equal((await client.probe()).available, false);
});

test('rejected fetch degrades to unavailable without throwing', async () => {
  const fetchMock = async () => { throw new Error('connection refused'); };
  const client = createDaemonClient(enabled, { fetch: fetchMock as typeof fetch });
  assert.equal((await client.probe()).available, false);
});

test('timeout degrades to unavailable', async () => {
  const fetchMock: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
    (init?.signal as AbortSignal).addEventListener('abort', () => reject(new Error('aborted')));
  });
  const client = createDaemonClient(enabled, { fetch: fetchMock, timeoutMs: 5 });
  assert.equal((await client.probe()).available, false);
});

test('malformed daemon config degrades to unavailable without throwing', async () => {
  const client = createDaemonClient(null, {
    fetch: async () => { throw new Error('must not fetch'); },
  });
  assert.deepEqual(await client.probe(), { available: false, version: '', capabilities: [] });
});

test('empty version is treated as an invalid health payload', async () => {
  const client = createDaemonClient(enabled, { fetch: jsonFetch({ ok: true, version: '', capabilities: [] }) });
  assert.equal((await client.probe()).available, false);
});

test('probe result cannot mutate the cached status', async () => {
  const client = createDaemonClient(enabled, { fetch: jsonFetch({ ok: true, version: '0.1.0', capabilities: ['fs'] }) });
  const probed = await client.probe();
  probed.capabilities.push('mutated');
  assert.deepEqual(client.status(), { available: true, version: '0.1.0', capabilities: ['fs'] });
});

test('a deployed page uses the page-relative public seam, a local page the loopback base', () => {
  const config = { baseUrl: 'http://127.0.0.1:8787', publicBaseUrl: './daemon' };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'location');
  try {
    Object.defineProperty(globalThis, 'location', {
      value: { hostname: 'real-life.dev', href: 'https://real-life.dev/ui/' },
      configurable: true,
    });
    assert.equal(resolveDaemonConfig(config)?.baseUrl, 'https://real-life.dev/ui/daemon');
    Object.defineProperty(globalThis, 'location', {
      value: { hostname: '127.0.0.1', href: 'http://127.0.0.1:4173/' },
      configurable: true,
    });
    assert.equal(resolveDaemonConfig(config)?.baseUrl, 'http://127.0.0.1:8787');
  } finally {
    if (original) Object.defineProperty(globalThis, 'location', original);
    else delete (globalThis as { location?: unknown }).location;
  }
});
