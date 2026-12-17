import assert from 'node:assert/strict';
import test from 'node:test';

import { loadOverrides, saveToRepo, setActiveWorkspace, setDaemonOverride } from '../src/persistence.ts';

function stubLocalStorage() {
  const store = new Map<string, string>();
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    },
  });
  return { store, restore: () => Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: original }) };
}

test('setDaemonOverride writes daemon config into rls-ui:config without dropping other overrides', () => {
  const ls = stubLocalStorage();
  try {
    setActiveWorkspace('cockpit');
    setDaemonOverride({ baseUrl: 'http://127.0.0.1:8787', enabled: true });
    const overrides = loadOverrides();
    assert.equal(overrides.active, 'cockpit');
    assert.equal(overrides.daemon?.baseUrl, 'http://127.0.0.1:8787');
    assert.equal(overrides.daemon?.enabled, true);
  } finally {
    ls.restore();
  }
});

test('setDaemonOverride merges partial patches so earlier daemon fields survive', () => {
  const ls = stubLocalStorage();
  try {
    setDaemonOverride({ baseUrl: 'http://127.0.0.1:8787', enabled: true });
    setDaemonOverride({ enabled: false });
    const daemon = loadOverrides().daemon!;
    assert.equal(daemon.baseUrl, 'http://127.0.0.1:8787');
    assert.equal(daemon.enabled, false);
  } finally {
    ls.restore();
  }
});

test('saveToRepo includes the daemon config in the dev write-back payload', async () => {
  const ls = stubLocalStorage();
  const originalFetch = globalThis.fetch;
  let posted: Record<string, string> = {};
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    posted = JSON.parse(String(init?.body || '{}')).files || {};
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    setDaemonOverride({ baseUrl: 'http://127.0.0.1:8787', enabled: true });
    assert.equal((await saveToRepo()).ok, true);
    const written = JSON.parse(posted['config/daemon.json']);
    assert.equal(written.baseUrl, 'http://127.0.0.1:8787');
    assert.equal(written.publicBaseUrl, './daemon');
    assert.equal(written.enabled, true);
    assert.equal(written.activeRepo, 'rls-ui');
    assert.deepEqual(written.repos, [
      { id: 'home', label: 'Home vault', root: '/mnt/knowledge/home' },
      { id: 'rls-ui', label: 'rls-ui', root: '/mnt/knowledge/rls-ui' },
      { id: 'rls-mobile', label: 'rls-mobile', root: '/mnt/knowledge/rls-mobile' },
      { id: 'gitea-forge-tools', label: 'gitea-forge-tools', root: '/mnt/knowledge/gitea-forge-tools' },
    ]);
    assert.deepEqual(written.opencode, { baseUrl: 'http://127.0.0.1:4096', uiProxyAddr: '127.0.0.1:8788', uiUrl: '' });
    // F07 adds the node list additively; the four stable ids stay intact.
    assert.deepEqual(written.telemetry.nodes.map((node: { id: string }) => node.id),
      ['raxxar', 'agx32', 'agx64', 'vmfarm']);
    assert.ok(posted['config/monitor.json']);
    assert.deepEqual(JSON.parse(posted['config/monitor.json']).targets.map((target: { id: string }) => target.id),
      ['raxxar', 'agx32', 'agx64', 'vmfarm']);
  } finally {
    globalThis.fetch = originalFetch;
    ls.restore();
  }
});
