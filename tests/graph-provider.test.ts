import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createGraphProvider,
  createLiveGraphProvider,
  createMockGraphProvider,
  type ParsedGraph,
} from '../src/data/graph-provider.ts';
import { rebuildGraphData } from '../src/data/graph-data.ts';
import { state } from '../src/state.ts';
import type { DaemonClient, DaemonStatus } from '../src/data/daemon.ts';
import type { DaemonConfig } from '../src/types.ts';

const enabled: DaemonConfig = { baseUrl: 'http://127.0.0.1:8787/', enabled: true };

function daemonWith(capabilities: string[]): DaemonClient {
  const status: DaemonStatus = { available: true, version: '0.1.0', capabilities };
  return { status: () => status, probe: async () => status };
}

test('mock graph provider keeps the 13-node / 18-edge offline baseline', async () => {
  const graph = await createMockGraphProvider().graph('home');
  assert.equal(graph.nodes.length, 13);
  assert.equal(graph.links.length, 18);
  assert.ok(graph.nodes.every(node => typeof node.path === 'string' && node.path.length > 0));
});

test('live graph provider validates and returns path-id payloads', async () => {
  const payload: ParsedGraph = {
    nodes: [
      { path: 'a/AGENTS.md', label: 'AGENTS.md', group: 'md' },
      { path: 'b/AGENTS.md', label: 'AGENTS.md', group: 'md' },
    ],
    links: [{ source: 'a/AGENTS.md', target: 'b/AGENTS.md' }],
  };
  const fetchMock = async () => new Response(JSON.stringify(payload), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
  const graph = await createLiveGraphProvider(enabled.baseUrl, { fetch: fetchMock }).graph('home');
  assert.deepEqual(graph, payload);
});

test('live graph provider rejects malformed payloads', async () => {
  const fetchMock = async () => new Response('{"nodes":"nope"}', {
    status: 200, headers: { 'content-type': 'application/json' },
  });
  await assert.rejects(() => createLiveGraphProvider(enabled.baseUrl, { fetch: fetchMock }).graph('home'));
});

test('composite provider uses mock without the graph capability', async () => {
  const fetchMock = async () => { throw new Error('must not fetch'); };
  const provider = createGraphProvider(enabled, daemonWith(['files']), { fetch: fetchMock });
  assert.equal((await provider.graph('home')).links.length, 18);
});

test('rebuildGraphData maps path links to numeric renderer ids', () => {
  const parsed: ParsedGraph = {
    nodes: [
      { path: 'a/AGENTS.md', label: 'AGENTS.md', group: 'md' },
      { path: 'b/AGENTS.md', label: 'AGENTS.md', group: 'md' },
      { path: 'c.md', label: 'c.md', group: 'md' },
    ],
    links: [
      { source: 'a/AGENTS.md', target: 'b/AGENTS.md' },
      { source: 'a/AGENTS.md', target: 'missing.md' },
    ],
  };
  rebuildGraphData('home', [], parsed);
  assert.deepEqual(state.nodes.map(node => node.path), ['a/AGENTS.md', 'b/AGENTS.md', 'c.md']);
  assert.deepEqual(state.links, [{ source: 0, target: 1 }]);
  assert.equal(new Set(state.nodes.map(node => node.path)).size, 3);
});
