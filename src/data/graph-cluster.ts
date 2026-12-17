import type { ParsedGraph } from './graph-provider.ts';

export interface GraphCluster {
  label: string;
  group: string;
  paths: string[];
}

export interface ClusteredGraph {
  graph: ParsedGraph;
  clusters: GraphCluster[];
  clustered: boolean;
}

/**
 * Collapse a graph to at most `limit` render nodes by merging link communities,
 * then by file group. Deterministic label propagation over the edges; nodes
 * without links fall back to their `group` bucket. Each bucket becomes one node
 * whose `paths` list the originals, so nothing is dropped.
 *
 * Ported from rls-mobile's cockpit graph so both surfaces degrade the same way
 * when a repository exceeds the 3D physics budget.
 */
export function clusterGraph(graph: ParsedGraph, limit: number): ClusteredGraph {
  if (graph.nodes.length <= limit) return { graph, clusters: [], clustered: false };
  const indexOf = new Map(graph.nodes.map((node, index) => [node.path, index]));
  const adjacency: number[][] = graph.nodes.map(() => []);
  graph.links.forEach(link => {
    const source = indexOf.get(link.source);
    const target = indexOf.get(link.target);
    if (source === undefined || target === undefined || source === target) return;
    adjacency[source].push(target);
    adjacency[target].push(source);
  });

  const labels = graph.nodes.map((_, index) => index);
  for (let pass = 0; pass < 8; pass += 1) {
    let changed = false;
    labels.forEach((label, id) => {
      const counts = new Map<number, number>();
      adjacency[id].forEach(neighbor => {
        const candidate = labels[neighbor];
        counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
      });
      if (!counts.size) return;
      let best = label;
      let bestCount = -1;
      counts.forEach((count, candidate) => {
        if (count > bestCount || (count === bestCount && candidate < best)) {
          best = candidate;
          bestCount = count;
        }
      });
      if (best !== label) {
        labels[id] = best;
        changed = true;
      }
    });
    if (!changed) break;
  }

  // Bucket by community *and* file group so one dense community cannot swallow
  // half the graph. Singletons keep their identity; only buckets of two or more
  // nodes collapse, lowest degree first, until the budget is met.
  const degree = new Array<number>(graph.nodes.length).fill(0);
  adjacency.forEach(neighbors => neighbors.forEach(id => { degree[id] += 1; }));
  const bucketOf = (id: number) =>
    adjacency[id].length ? `c:${labels[id]}:${graph.nodes[id].group}` : `g:${graph.nodes[id].group}`;

  const candidates = graph.nodes.map((_, id) => id)
    .sort((a, b) => degree[a] - degree[b] || graph.nodes[a].path.localeCompare(graph.nodes[b].path));
  const mergedBuckets = new Map<string, number[]>();
  let removed = 0;
  for (const id of candidates) {
    if (graph.nodes.length - removed + mergedBuckets.size <= limit) break;
    const key = bucketOf(id);
    const bucket = mergedBuckets.get(key) ?? [];
    bucket.push(id);
    mergedBuckets.set(key, bucket);
    removed += 1;
  }

  const mergedIds = new Set<number>();
  mergedBuckets.forEach(members => members.forEach(id => mergedIds.add(id)));
  const ordered: number[][] = graph.nodes
    .map((_, id) => id)
    .filter(id => !mergedIds.has(id))
    .sort((a, b) => graph.nodes[a].path.localeCompare(graph.nodes[b].path))
    .map(id => [id]);
  const clusterBuckets = [...mergedBuckets.values()]
    .sort((a, b) => graph.nodes[a[0]].path.localeCompare(graph.nodes[b[0]].path));
  clusterBuckets.forEach(members => ordered.push(members));

  const nodes: ParsedGraph['nodes'] = [];
  const clusters: GraphCluster[] = [];
  ordered.forEach((members, bucketIndex) => {
    const entries = members.map(id => graph.nodes[id]);
    if (entries.length === 1) {
      nodes.push(entries[0]);
      return;
    }
    const counts = new Map<string, number>();
    entries.forEach(entry => counts.set(entry.group, (counts.get(entry.group) ?? 0) + 1));
    let group = entries[0].group;
    let best = -1;
    counts.forEach((count, candidate) => {
      if (count > best) {
        best = count;
        group = candidate;
      }
    });
    const label = `${group} · ${entries.length}`;
    clusters.push({ label, group, paths: entries.map(entry => entry.path) });
    nodes.push({ path: `cluster:${bucketIndex}:${group}`, label, group });
  });

  const nextIndex = new Map<string, number>();
  ordered.forEach((members, bucketIndex) => {
    members.forEach(id => nextIndex.set(graph.nodes[id].path, bucketIndex));
  });
  const seen = new Set<string>();
  const links: ParsedGraph['links'] = [];
  graph.links.forEach(link => {
    const source = nextIndex.get(link.source);
    const target = nextIndex.get(link.target);
    if (source === undefined || target === undefined || source === target) return;
    const key = `${source}\u0000${target}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ source: nodes[source].path, target: nodes[target].path });
  });

  return { graph: { nodes, links }, clusters, clustered: true };
}
