import assert from 'node:assert/strict';
import test from 'node:test';

Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { getElementById: () => null },
});

const { focusFile } = await import('../src/views/file-explorer.ts');
const { state } = await import('../src/state.ts');
const { findActiveNode, setActiveTree } = await import('../src/data/repo-store.ts');
const { withPaths } = await import('../src/data/live-repos.ts');
const { MAX_GRAPH_NODES, rebuildGraphData } = await import('../src/data/graph-data.ts');
const { REPOSITORIES } = await import('../src/data/repositories.ts');

test('focusFile keys on repo-relative path while displaying the basename', () => {
  setActiveTree(withPaths(REPOSITORIES.home.tree));
  rebuildGraphData('home');
  focusFile('00_System/repo-map/index.md');
  assert.equal(state.focusPath, '00_System/repo-map/index.md');
  assert.equal(state.focusFile, 'index.md');
  const node = state.nodes.find(n => n.path === '00_System/repo-map/index.md');
  assert.ok(node, 'graph node carries the same path identity');
  assert.equal(state.selectedNode, node.id);
});

test('duplicate basenames resolve to the focused path, not the first match', () => {
  setActiveTree(withPaths(REPOSITORIES.home.tree));
  rebuildGraphData('home');
  focusFile('06_Projects/rls-ui/AGENTS.md');
  const expected = state.nodes.find(n => n.path === '06_Projects/rls-ui/AGENTS.md');
  assert.ok(expected);
  assert.equal(state.selectedNode, expected.id);
  assert.notEqual(state.selectedNode, state.nodes.find(n => n.label === 'AGENTS.md')?.id);
});

test('a missing focused path never selects a duplicate basename', () => {
  setActiveTree(withPaths(REPOSITORIES.home.tree));
  rebuildGraphData('home');
  focusFile('missing/AGENTS.md');
  assert.equal(state.selectedNode, null);
  state.focusPath = null;
  state.focusFile = null;
});

test('active tree lookup uses path rather than a filename label', () => {
  setActiveTree(withPaths(REPOSITORIES.home.tree));
  assert.equal(findActiveNode('02_Daily/PLAN.md')?.name, 'PLAN.md');
  assert.equal(findActiveNode('PLAN.md'), null);
});

test('graph physics caps live trees independently of the file tree', () => {
  const many = Array.from({ length: MAX_GRAPH_NODES + 50 }, (_, i) => ({
    name: `file-${i}.md`, type: 'file' as const, path: `file-${i}.md`,
  }));
  setActiveTree(many);
  rebuildGraphData('home');
  assert.equal(state.nodes.length, MAX_GRAPH_NODES);
  setActiveTree(withPaths(REPOSITORIES.home.tree));
});
