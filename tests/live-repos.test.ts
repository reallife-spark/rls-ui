import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createMockRepoProvider,
  createRepoProvider,
  findNodeByPath,
  withPaths,
  type RepoProvider,
} from '../src/data/live-repos.ts';
import type { DaemonClient, DaemonStatus } from '../src/data/daemon.ts';
import type { DaemonConfig } from '../src/types.ts';
import { REPOSITORIES } from '../src/data/repositories.ts';

const enabled: DaemonConfig = { baseUrl: 'http://127.0.0.1:8787/', enabled: true };

function daemonWith(capabilities: string[]): DaemonClient {
  const status: DaemonStatus = { available: true, version: '0.1.0', capabilities };
  return { status: () => status, probe: async () => status };
}

function fetchRoutes(routes: Record<string, unknown>): typeof fetch {
  return async (input: RequestInfo | URL) => {
    const url = String(input);
    const key = Object.keys(routes).find(route => url.endsWith(route));
    if (!key) return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(routes[key]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  url: string;
  closed = false;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  close() { this.closed = true; this.onclose?.(); }
  emit(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
}

test('withPaths assigns repo-relative paths and keeps expansion state', () => {
  const nodes = withPaths([{ name: 'docs', type: 'folder', expanded: true, children: [
    { name: 'index.md', type: 'file' },
  ] }]);
  assert.equal(nodes[0].path, 'docs');
  assert.equal(nodes[0].expanded, true);
  assert.equal(nodes[0].children?.[0].path, 'docs/index.md');
  assert.equal(REPOSITORIES.home.tree[0].path, undefined, 'the mock registry must not be mutated');
});

test('withPaths reapplies remembered expansion state by path', () => {
  const nodes = withPaths([{ name: 'docs', type: 'folder', children: [
    { name: 'index.md', type: 'file' },
  ] }], '', new Set(['docs']));
  assert.equal(nodes[0].path, 'docs');
  assert.equal(nodes[0].expanded, true);
});

test('findNodeByPath resolves a nested node by path, not by index', () => {
  const nodes = withPaths(REPOSITORIES.home.tree);
  const node = findNodeByPath(nodes, '00_System/repo-map/index.md');
  assert.equal(node?.name, 'index.md');
  assert.equal(node?.type, 'file');
  assert.equal(findNodeByPath(nodes, 'missing.md'), null);
});

test('mock provider lists the offline registry and never subscribes to a socket', () => {
  const provider: RepoProvider = createMockRepoProvider();
  const unsubscribe = provider.subscribe(() => { throw new Error('mock must not emit'); });
  unsubscribe();
  return provider.list().then(list => {
    assert.ok(list.some(repo => repo.id === 'home'));
    assert.ok(list.some(repo => repo.id === 'office'));
    return provider.tree('home');
  }).then(tree => {
    assert.equal(tree[0].path, '00_System');
  });
});

test('disabled daemon composite never fetches and returns the mock tree', async () => {
  const fetchMock = async () => { throw new Error('must not fetch'); };
  const provider = createRepoProvider({ baseUrl: 'http://127.0.0.1:8787', enabled: false }, daemonWith(['files']), { fetch: fetchMock });
  assert.equal((await provider.tree('home'))[0].name, '00_System');
});

test('composite provider falls back to mock when files capability is absent', async () => {
  const fetchMock = async () => { throw new Error('must not fetch'); };
  const provider = createRepoProvider(enabled, daemonWith([]), { fetch: fetchMock });
  assert.equal((await provider.tree('home'))[0].name, '00_System');
});

test('composite provider serves the live registry and tree when available', async () => {
  const fetchMock = fetchRoutes({
    '/api/repos': [{ id: 'real', label: 'Real Home', cwd: '/tmp/real', root: '/tmp/real' }],
    '/api/repos/real/tree': [{ name: 'LIVE.md', type: 'file', path: 'LIVE.md' }],
  });
  const provider = createRepoProvider(enabled, daemonWith(['files']), { fetch: fetchMock });
  assert.deepEqual(await provider.list(), [{ id: 'real', label: 'Real Home', cwd: '/tmp/real', root: '/tmp/real' }]);
  assert.deepEqual(await provider.tree('real'), [{ name: 'LIVE.md', type: 'file', path: 'LIVE.md' }]);
});

test('office stays mock-backed even when the daemon is live', async () => {
  const fetchMock = fetchRoutes({
    '/api/repos': [{ id: 'real', label: 'Real', cwd: '/tmp/real', root: '/tmp/real' }],
  });
  const provider = createRepoProvider(enabled, daemonWith(['files']), { fetch: fetchMock });
  const tree = await provider.tree('office');
  assert.deepEqual(tree, []);
});

test('a failing live registry falls back to the offline registry', async () => {
  const fetchMock = async () => new Response('{}', { status: 500 });
  const provider = createRepoProvider(enabled, daemonWith(['files']), { fetch: fetchMock });
  assert.ok((await provider.list()).some(repo => repo.id === 'office'));
});

test('live provider parses WebSocket change events and closes on unsubscribe', async () => {
  FakeWebSocket.instances = [];
  const provider = createRepoProvider(enabled, daemonWith(['files']), {
    fetch: fetchRoutes({ '/api/repos': [{ id: 'real', cwd: '/tmp/real', root: '/tmp/real' }] }),
    WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
  });
  const changes: string[] = [];
  const unsubscribe = provider.subscribe(change => changes.push(`${change.type}:${change.repo}`));
  const socket = FakeWebSocket.instances[0];
  assert.ok(socket, 'a loopback WebSocket was opened');
  assert.equal(new URL(socket.url).hostname, '127.0.0.1');
  socket.emit({ type: 'tree:updated', repo: 'real', path: 'LIVE.md' });
  assert.deepEqual(changes, ['tree:updated:real']);
  unsubscribe();
  assert.equal(socket.closed, true);
});

test('parseDirListing accepts the daemon object and a bare array fallback', async () => {
  const { parseDirListing } = await import('../src/data/live-repos.ts');
  assert.deepEqual(parseDirListing({
    path: 'docs', entries: [
      { name: 'a.md', type: 'file', path: 'docs/a.md' },
      { name: 'link', type: 'folder', path: 'docs/link', link: '../target' },
    ], truncated: true,
  }), {
    path: 'docs',
    entries: [
      { name: 'a.md', type: 'file', path: 'docs/a.md' },
      { name: 'link', type: 'folder', path: 'docs/link', link: '../target' },
    ],
    truncated: true,
  });
  assert.deepEqual(parseDirListing([{ name: 'a.md', type: 'file', path: 'a.md' }]), {
    path: '', entries: [{ name: 'a.md', type: 'file', path: 'a.md' }], truncated: false,
  });
  assert.equal(parseDirListing({ nope: true }), null);
  assert.equal(parseDirListing('x'), null);
});

test('mock provider serves one directory level by repo-relative path', async () => {
  assert.equal(createMockRepoProvider().live, false);
  const provider = createMockRepoProvider();
  const root = await provider.dir('home', '');
  assert.ok(root.entries.some(entry => entry.name === '00_System' && entry.path === '00_System' && entry.type === 'folder'));
  const nested = await provider.dir('home', '00_System');
  assert.ok(nested.entries.some(entry => entry.name === 'AGENTS.md' && entry.path === '00_System/AGENTS.md'));
  assert.deepEqual((await provider.dir('home', 'missing')).entries, []);
});

test('live provider requests the encoded /dir level and reports links', async () => {
  const urls: string[] = [];
  const fetchMock: typeof fetch = async input => {
    urls.push(String(input));
    return new Response(JSON.stringify({
      path: 'a b', entries: [{ name: 'link', type: 'folder', path: 'a b/link', link: '/target' }], truncated: false,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const provider = createRepoProvider(enabled, daemonWith(['files']), {
    fetch: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/repos')) {
        return new Response(JSON.stringify([{ id: 'real', label: 'Real', cwd: '/r', root: '/r' }]), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      return fetchMock(input, init);
    },
  });
  const listing = await provider.dir('real', 'a b');
  assert.equal(provider.live, true);
  assert.equal(listing.entries[0].link, '/target');
  assert.ok(urls.some(url => url.endsWith('/api/repos/real/dir?path=a%20b')));
});

test('a failing live directory stays an error so the pane can retry', async () => {
  const provider = createRepoProvider(enabled, daemonWith(['files']), {
    fetch: async input => {
      const url = String(input);
      if (url.endsWith('/api/repos')) {
        return new Response(JSON.stringify([{ id: 'real', label: 'Real', cwd: '/r', root: '/r' }]), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 500 });
    },
  });
  await assert.rejects(() => provider.dir('real', 'docs'), /daemon responded 500/);
  // An unregistered repo still falls back to the mock registry.
  const mock = await provider.dir('office', '');
  assert.ok(Array.isArray(mock.entries));
});
