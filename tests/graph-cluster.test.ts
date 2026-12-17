import assert from 'node:assert/strict';
import test from 'node:test';
import { clusterGraph } from '../src/data/graph-cluster.ts';

function chain(count: number) {
  const nodes = Array.from({ length: count }, (_, i) => ({ path: `f${i}.md`, label: `f${i}.md`, group: 'md' }));
  const links = Array.from({ length: count - 1 }, (_, i) => ({ source: `f${i}.md`, target: `f${i + 1}.md` }));
  return { nodes, links };
}

test('a graph under the limit is returned untouched', () => {
  const graph = chain(10);
  const result = clusterGraph(graph, 50);
  assert.equal(result.clustered, false);
  assert.deepEqual(result.clusters, []);
  assert.equal(result.graph.nodes.length, 10);
});

test('clustering respects the budget and drops nothing', () => {
  const graph = chain(400);
  const result = clusterGraph(graph, 200);
  assert.equal(result.clustered, true);
  assert.ok(result.graph.nodes.length <= 200, `nodes ${result.graph.nodes.length}`);
  const covered = new Set<string>(result.clusters.flatMap(cluster => cluster.paths));
  result.graph.nodes.forEach(node => {
    if (!node.path.startsWith('cluster:')) covered.add(node.path);
  });
  assert.equal(covered.size, graph.nodes.length, 'every source path stays represented');
});

test('clustering is deterministic', () => {
  const graph = chain(400);
  const first = clusterGraph(graph, 200);
  const second = clusterGraph(graph, 200);
  assert.deepEqual(first.graph, second.graph);
  assert.deepEqual(first.clusters, second.clusters);
});

test('links collapse to one edge per merged pair', () => {
  const graph = chain(400);
  const result = clusterGraph(graph, 200);
  const keys = result.graph.links.map(link => `${link.source}\u0000${link.target}`);
  assert.equal(new Set(keys).size, keys.length);
  result.graph.links.forEach(link => {
    assert.notEqual(link.source, link.target);
  });
});
