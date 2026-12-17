import assert from 'node:assert/strict';
import test from 'node:test';

import {
  fitStarmapCamera,
  nodeDegrees,
  nodeRanks,
  rankBiasedLayout,
  shouldFallback,
  starmapColor,
  starmapFixture,
  starmapLabelBudget,
  starmapStarCount,
  starRadius,
  STARMAP_LABEL_CAP,
  STARMAP_PALETTES,
} from '../src/data/starmap.ts';
import { applyStarmapFixture, fitStarmapView, project } from '../src/data/graph-data.ts';
import { state, type Camera, type GraphNode } from '../src/state.ts';

const links = (pairs: Array<[number, number]>) => pairs.map(([source, target]) => ({ source, target }));

function restore(): void {
  state.nodes = [];
  state.links = [];
  state.selectedNode = null;
  state.graphMode = '2d';
  state.starmapLayout = 'rank';
  state.cam = { x: 0, y: 0, zoom: 1, rotX: 0.35, rotY: 0.45 };
}

test('wayfinder and token palettes map file groups to star colours', () => {
  assert.equal(STARMAP_PALETTES.wayfinder.md.core, '#b9d6c4');
  assert.equal(STARMAP_PALETTES.token.md.core, '#bc8cff');
  assert.equal(starmapColor('wayfinder', 'ts').glow, '#2f9be0');
  assert.equal(starmapColor('token', 'unknown').core, STARMAP_PALETTES.token.other.core);
  assert.equal(starmapColor('wayfinder', 'go').label, '#ffe6a0');
});

test('nodeDegrees counts both endpoints and ignores out-of-range links', () => {
  assert.deepEqual(nodeDegrees(4, links([[0, 1], [0, 2], [2, 3], [9, 0], [1, 9]])), [3, 2, 2, 1]);
  assert.deepEqual(nodeDegrees(0, links([[0, 1]])), []);
});

test('nodeRanks is longest-path depth from directed edges', () => {
  assert.deepEqual(nodeRanks(3, links([[0, 1], [1, 2]])), [0, 1, 2]);
  // Diamond: 0→1→3 and 0→2→3 keeps depth 2, not 1.
  assert.deepEqual(nodeRanks(4, links([[0, 1], [0, 2], [1, 3], [2, 3]])), [0, 1, 1, 2]);
});

test('nodeRanks guards cycles and caps deep chains', () => {
  const cycle = nodeRanks(2, links([[0, 1], [1, 0]]));
  assert.ok(cycle.every(rank => rank <= 1), `cycle ranks ${cycle}`);
  assert.deepEqual(nodeRanks(1, links([[0, 0]])), [0]);
  const chain = Array.from({ length: 10 }, (_, id) => ({ source: id, target: id + 1 }));
  const ranks = nodeRanks(11, chain);
  assert.equal(ranks[10], 5);
  assert.ok(ranks.every(rank => rank <= 5));
});

test('rankBiasedLayout is deterministic and rank-biased', () => {
  const chain = Array.from({ length: 19 }, (_, id) => ({ source: id, target: id + 1 }));
  const ranks = nodeRanks(20, chain);
  const first = rankBiasedLayout(20, chain, ranks);
  const again = rankBiasedLayout(20, chain, ranks);
  const other = rankBiasedLayout(20, chain, ranks, { seed: 99 });
  assert.deepEqual(first, again);
  assert.notDeepEqual(first, other);
  const meanRadius = (rank: number) => {
    const points = first.filter((_, id) => ranks[id] === rank);
    return points.reduce((sum, point) => sum + Math.hypot(point.x, point.y), 0) / points.length;
  };
  assert.ok(meanRadius(0) < meanRadius(3), `rank 0 ${meanRadius(0)} vs rank 3 ${meanRadius(3)}`);
});

test('star radius scales with degree inside a bounded range', () => {
  assert.equal(starRadius(0), 4.6);
  assert.ok(starRadius(2) > starRadius(1));
  assert.equal(starRadius(99), 7.8);
  assert.equal(starRadius(-3), 4.6);
});

test('fitStarmapCamera keeps every point inside the padded viewport', () => {
  const points = [{ x: -500, y: -200 }, { x: 500, y: 200 }, { x: 0, y: 0 }];
  const fit = fitStarmapCamera(points, 1000, 600);
  assert.ok(fit.zoom >= 0.15 && fit.zoom <= 1.4, `zoom ${fit.zoom}`);
  points.forEach(point => {
    const x = 500 + point.x * fit.zoom + fit.x;
    const y = 300 + point.y * fit.zoom + fit.y;
    assert.ok(x >= 20 && x <= 980, `x ${x}`);
    assert.ok(y >= 54 && y <= 528, `y ${y}`);
  });
  assert.deepEqual(fitStarmapCamera([], 1000, 600), { x: 0, y: 0, zoom: 1 });
});

test('star density scales the base count while the renderer caps at capacity', () => {
  assert.equal(starmapStarCount(140, 1), 140);
  assert.equal(starmapStarCount(140, 1.6), 224);
  assert.equal(starmapStarCount(140, 0.4), 56);
  assert.equal(starmapStarCount(140, Number.NaN), 140);
});

test('labels hide when zoomed out and scale up to the cap', () => {
  assert.equal(starmapLabelBudget(0.1), 0);
  assert.equal(starmapLabelBudget(0.3), 24);
  assert.equal(starmapLabelBudget(1), STARMAP_LABEL_CAP);
  assert.equal(starmapLabelBudget(4), STARMAP_LABEL_CAP);
});

test('fallback needs sustained overruns, not one slow frame', () => {
  const frames = (count: number, ms: number) => Array.from({ length: count }, () => ms);
  assert.equal(shouldFallback(frames(60, 16)), false);
  assert.equal(shouldFallback(frames(60, 40)), true);
  assert.equal(shouldFallback(frames(20, 100)), false);
  assert.equal(shouldFallback([...frames(60, 16), 500, 900]), false);
  assert.equal(shouldFallback([]), false);
});

test('fixture graphs are deterministic and share the production rank/layout path', () => {
  const small = starmapFixture(26);
  const large = starmapFixture(300);
  assert.equal(small.nodes.length, 26);
  assert.equal(large.nodes.length, 300);
  assert.equal(new Set(large.nodes.map(node => node.path)).size, 300);
  assert.ok(large.links.length > 300);
  assert.deepEqual(starmapFixture(26), small);
  assert.ok(large.nodes.every(node => node.group !== 'other'));
});

test('applyStarmapFixture builds a 300-node star-map and restores cleanly', () => {
  restore();
  applyStarmapFixture(300);
  assert.equal(state.nodes.length, 300);
  assert.ok(state.links.length > 300);
  assert.ok(state.nodes.every(node => typeof node.sx === 'number' && typeof node.sy === 'number'));
  assert.ok(state.nodes.every(node => (node.rank ?? 0) <= 5 && (node.degree ?? 0) > 0));
  assert.ok(state.nodes.some(node => (node.rank ?? 0) > 0));
  assert.equal(state.selectedNode, null);
  restore();
});

test('physics layout projects the live positions instead of the frozen layout', () => {
  restore();
  state.cam = { x: 0, y: 0, zoom: 1, rotX: 0, rotY: 0 };
  state.starmapLayout = 'physics';
  const node: GraphNode = {
    id: 0, label: 'a.md', path: 'a.md', group: 'md', color: '#fff',
    x: 30, y: -12, z: 0, vx: 0, vy: 0, vz: 0, sx: 500, sy: 500,
  };
  assert.deepEqual(project(node), { x: 30, y: -12, depth: 0, scale: 1 });
  state.nodes = [node];
  fitStarmapView(800, 600);
  assert.ok(Math.abs(state.cam.x + 30 * state.cam.zoom) < 1e-9);
  assert.ok(Math.abs(state.cam.x + 500 * state.cam.zoom) > 1);
  restore();
});

test('2D projection applies the star-map layout and zoom', () => {
  restore();
  const camera: Camera = { x: 10, y: 20, zoom: 2, rotX: 0, rotY: 0 };
  state.cam = camera;
  const node: GraphNode = {
    id: 0, label: 'a.md', path: 'a.md', group: 'md', color: '#fff',
    x: 999, y: 999, z: 0, vx: 0, vy: 0, vz: 0, sx: 5, sy: -3,
  };
  const point = project(node);
  assert.equal(point.x, 20);
  assert.equal(point.y, 14);
  assert.equal(point.scale, 2);
  restore();
});
