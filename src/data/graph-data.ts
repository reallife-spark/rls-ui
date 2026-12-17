import { fileExt } from './repositories.ts';
import { getActiveTree } from './repo-store.ts';
import { mockGraphForTree, type ParsedGraph } from './graph-provider.ts';
import { clusterGraph, type GraphCluster } from './graph-cluster.ts';
import { fitStarmapCamera, nodeDegrees, nodeRanks, rankBiasedLayout, starmapFixture } from './starmap.ts';
import { clamp, events, state, type Camera, type GraphNode } from '../state.ts';

// Per-frame physics is O(n²); live roots are capped independently of the tree cap.
export const MAX_GRAPH_NODES = 300;
// 3D simulates every node, so above this budget link communities collapse into
// cluster stars instead of the tail of the graph being dropped.
export const MAX_3D_NODES = 200;
// 2D physics is refused above this count; the rank layout reads better than a
// half-simulated cloud.
export const MAX_PHYSICS_NODES = 160;

export interface GraphClusterState {
  clusters: GraphCluster[];
  total: number;
  clustered: boolean;
}

let rawGraph: ParsedGraph | null = null;
let clusterState: GraphClusterState = { clusters: [], total: 0, clustered: false };

/** What the last model build did: cluster groups, original total, collapsed flag. */
export function graphClusterState(): GraphClusterState {
  return clusterState;
}

/** Physics is only allowed where it can finish a frame. */
export function physicsAllowed(): boolean {
  return state.graphMode === '3d' || state.nodes.length <= MAX_PHYSICS_NODES;
}

export const NODE_COLORS: Record<string, string> = {
  md: '#bc8cff', ts: '#58a6ff', go: '#3fb950', py: '#d29922',
  html: '#f78166', json: '#d29922', other: '#8b949e',
};

export function nodeColor(name: string): string {
  return NODE_COLORS[fileExt(name)] || NODE_COLORS.other;
}

/** Map daemon path ids to the numeric ids the canvas renderer uses. */
export function rebuildGraphData(_repo: string, tree = getActiveTree(), parsed?: ParsedGraph): void {
  rawGraph = parsed || mockGraphForTree(tree);
  applyGraphModel();
}

/** Rebuild the render model for the current camera mode (2D keeps every node,
 *  3D collapses link communities above MAX_3D_NODES). */
export function applyGraphModel(): void {
  if (!rawGraph) return;
  if (state.graphMode === '3d' && rawGraph.nodes.length > MAX_3D_NODES) {
    const clustered = clusterGraph(rawGraph, MAX_3D_NODES);
    clusterState = { clusters: clustered.clusters, total: rawGraph.nodes.length, clustered: clustered.clustered };
    applyParsedGraph(clustered.graph);
    return;
  }
  clusterState = { clusters: [], total: rawGraph.nodes.length, clustered: false };
  applyParsedGraph(rawGraph);
}

function applyParsedGraph(source: ParsedGraph): void {
  const selectedPath = state.nodes[state.selectedNode ?? -1]?.path;
  const nodes = source.nodes.slice(0, MAX_GRAPH_NODES);
  const indexByPath = new Map(nodes.map((node, i) => [node.path, i]));
  state.nodes = nodes.map((node, i) => ({
    id: i, label: node.label, path: node.path, group: node.group, color: nodeColor(node.label),
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, sx: 0, sy: 0,
  }));
  state.links = [];
  source.links.forEach(link => {
    const sourceIndex = indexByPath.get(link.source);
    const targetIndex = indexByPath.get(link.target);
    if (sourceIndex === undefined || targetIndex === undefined) return;
    state.links.push({ source: sourceIndex, target: targetIndex });
  });
  const degrees = nodeDegrees(state.nodes.length, state.links);
  const ranks = nodeRanks(state.nodes.length, state.links);
  const layout = rankBiasedLayout(state.nodes.length, state.links, ranks);
  const spatial = state.graphMode === '3d';
  const count = state.nodes.length;
  const maxRank = Math.max(1, ...ranks);
  const golden = Math.PI * (3 - Math.sqrt(5));
  state.nodes.forEach((node, index) => {
    node.degree = degrees[index];
    node.rank = ranks[index];
    node.sx = layout[index]?.x ?? 0;
    node.sy = layout[index]?.y ?? 0;
    if (spatial) {
      // Fibonacci shell: hubs sit near the core and leaves fill the volume, so
      // 3D does not render as a tilted flat ring.
      const t = count > 1 ? index / (count - 1) : 0.5;
      const yUnit = 1 - t * 2;
      const ring = Math.sqrt(Math.max(0, 1 - yUnit * yUnit));
      const theta = golden * index;
      const shell = 80 + 220 * ((ranks[index] ?? 0) / maxRank);
      node.x = Math.cos(theta) * ring * shell;
      node.y = yUnit * shell;
      node.z = Math.sin(theta) * ring * shell;
    } else {
      const angle = (index / Math.max(1, count)) * Math.PI * 2;
      const radius = 100 + (index % 5) * 30;
      node.x = Math.cos(angle) * radius;
      node.y = Math.sin(angle) * radius;
      node.z = ((index % 3) - 1) * 55;
    }
  });
  state.selectedNode = selectedPath
    ? state.nodes.find(node => node.path === selectedPath)?.id ?? null
    : null;
  state.hoverNode = null;
  state.dragNode = null;
  state.dragOrbit = null;
  state.dragPointerId = null;
  events.emit('graph:layout');
}

/** Deterministic 26/300-node fixture used by the visual check and smoke harness. */
export function applyStarmapFixture(count: number): void {
  rawGraph = starmapFixture(count);
  applyGraphModel();
}

/** The camera the active 2D layout should ease towards; the caller animates it. */
export function starmapFitTarget(width: number, height: number): { x: number; y: number; zoom: number } {
  const rank = state.starmapLayout === 'rank';
  const points = state.nodes.map(node => rank
    ? { x: node.sx ?? node.x, y: node.sy ?? node.y }
    : { x: node.x, y: node.y });
  return fitStarmapCamera(points, width, height);
}

/** Fit the star-map camera to the active 2D layout. */
export function fitStarmapView(width: number, height: number): void {
  const fit = starmapFitTarget(width, height);
  state.cam = { ...state.cam, x: fit.x, y: fit.y, zoom: fit.zoom };
}

export function project(node: GraphNode) {
  if (state.graphMode === '2d') {
    const rank = state.starmapLayout === 'rank';
    return {
      x: (rank ? (node.sx ?? node.x) : node.x) * state.cam.zoom + state.cam.x,
      y: (rank ? (node.sy ?? node.y) : node.y) * state.cam.zoom + state.cam.y,
      depth: 0,
      scale: state.cam.zoom,
    };
  }
  const cy = Math.cos(state.cam.rotY), sy = Math.sin(state.cam.rotY);
  const cx = Math.cos(state.cam.rotX), sx = Math.sin(state.cam.rotX);
  const x1 = node.x * cy - node.z * sy;
  const z1 = node.x * sy + node.z * cy;
  const y1 = node.y * cx - z1 * sx;
  const z2 = node.y * sx + z1 * cx;
  const persp = 600 / Math.max(140, 600 - z2);
  return {
    x: x1 * persp * state.cam.zoom + state.cam.x,
    y: y1 * persp * state.cam.zoom + state.cam.y,
    depth: z2,
    scale: persp * state.cam.zoom,
  };
}

export const ORBIT_SENSITIVITY = 0.006;
export const MAX_ORBIT_X = 1.4;

function wrapAngle(value: number): number {
  const turn = Math.PI * 2;
  return ((value + Math.PI) % turn + turn) % turn - Math.PI;
}

/** Screen-delta → camera orbit. Vertical rotation is clamped before gimbal flip. */
export function orbitFromDelta(cam: Camera, dx: number, dy: number): Pick<Camera, 'rotX' | 'rotY'> {
  return {
    rotX: clamp(cam.rotX + dy * ORBIT_SENSITIVITY, -MAX_ORBIT_X, MAX_ORBIT_X),
    rotY: wrapAngle(cam.rotY + dx * ORBIT_SENSITIVITY),
  };
}

/** Inverse of the linearized projection: world delta in the camera plane. */
export function cameraPlaneDelta(dx: number, dy: number, cam: Camera, depth = 0): { x: number; y: number; z: number } {
  const scale = 600 / Math.max(140, 600 - depth) * cam.zoom;
  const cy = Math.cos(cam.rotY), sy = Math.sin(cam.rotY);
  const cx = Math.cos(cam.rotX), sx = Math.sin(cam.rotX);
  const right = dx / scale;
  const up = dy / scale;
  return {
    x: cy * right - sx * sy * up,
    y: cx * up,
    z: -sy * right - sx * cy * up,
  };
}

/** Camera target that fills the viewport with the projected 3D volume. */
export function fit3DTarget(width: number, height: number): { x: number; y: number; zoom: number } {
  if (state.nodes.length === 0) return { x: 0, y: 0, zoom: state.cam.zoom };
  const saved = state.cam;
  state.cam = { ...saved, x: 0, y: 0, zoom: 1 };
  const points = state.nodes.map(project);
  state.cam = saved;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const zoom = clamp(Math.min((width * 0.84) / spanX, (height * 0.84) / spanY), 0.15, 4);
  return {
    x: -((minX + maxX) / 2) * zoom,
    y: -((minY + maxY) / 2) * zoom,
    zoom,
  };
}

export function fit3DView(width: number, height: number): void {
  state.cam = { ...state.cam, ...fit3DTarget(width, height) };
}

interface SpatialTransition {
  from: number[];
  to: number[];
  elapsed: number;
}

const SPATIAL_TRANSITION_MS = 520;
let spatialTransition: SpatialTransition | null = null;

/** Ease node positions from the 2D layout into the 3D volume. */
export function beginSpatialTransition(from: ReadonlyArray<{ x: number; y: number; z: number }>): void {
  if (from.length !== state.nodes.length || state.nodes.length === 0) {
    spatialTransition = null;
    return;
  }
  spatialTransition = {
    from: from.flatMap(point => [point.x, point.y, point.z]),
    to: state.nodes.flatMap(node => [node.x, node.y, node.z]),
    elapsed: 0,
  };
  state.nodes.forEach((node, index) => {
    const start = from[index];
    node.x = start.x; node.y = start.y; node.z = start.z;
    node.vx = 0; node.vy = 0; node.vz = 0;
  });
}

/** Returns true while the transition still owns positions (physics is paused). */
export function advanceSpatialTransition(deltaMs: number): boolean {
  if (!spatialTransition) return false;
  spatialTransition.elapsed += Math.max(0, deltaMs);
  const t = clamp(spatialTransition.elapsed / SPATIAL_TRANSITION_MS, 0, 1);
  const ease = t * t * (3 - 2 * t);
  const { from, to } = spatialTransition;
  state.nodes.forEach((node, index) => {
    node.x = from[index * 3] + (to[index * 3] - from[index * 3]) * ease;
    node.y = from[index * 3 + 1] + (to[index * 3 + 1] - from[index * 3 + 1]) * ease;
    node.z = from[index * 3 + 2] + (to[index * 3 + 2] - from[index * 3 + 2]) * ease;
  });
  if (t >= 1) {
    spatialTransition = null;
    return false;
  }
  return true;
}

export function physicsStep(): void {
  const nodes = state.nodes;
  const spatial = state.graphMode === '3d';
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const dx = nodes[j].x - nodes[i].x, dy = nodes[j].y - nodes[i].y;
      const dz = spatial ? nodes[j].z - nodes[i].z : 0;
      const d2 = dx * dx + dy * dy + dz * dz + 1;
      const d = Math.sqrt(d2);
      const f = Math.min(1.6, 800 / d2);
      nodes[i].vx -= dx / d * f; nodes[i].vy -= dy / d * f;
      nodes[j].vx += dx / d * f; nodes[j].vy += dy / d * f;
      if (spatial) {
        nodes[i].vz -= dz / d * f; nodes[j].vz += dz / d * f;
      }
    }
  }
  state.links.forEach(link => {
    const a = nodes[link.source], b = nodes[link.target];
    if (!a || !b) return;
    const dx = b.x - a.x, dy = b.y - a.y, dz = spatial ? b.z - a.z : 0;
    const d = Math.hypot(dx, dy, dz) || 1;
    const f = (d - 110) * 0.004;
    a.vx += dx / d * f; a.vy += dy / d * f;
    b.vx -= dx / d * f; b.vy -= dy / d * f;
    if (spatial) {
      a.vz += dz / d * f; b.vz -= dz / d * f;
    }
  });
  nodes.forEach(node => {
    if (state.dragNode === node) return;
    node.x += clamp(node.vx, -6, 6);
    node.y += clamp(node.vy, -6, 6);
    node.vx *= 0.86; node.vy *= 0.86;
    if (!spatial) return;
    node.z += clamp(node.vz, -6, 6);
    node.vz *= 0.86;
    // Soft wall keeps the shell on screen without hard-clamping physics.
    const r = Math.hypot(node.x, node.y, node.z);
    if (r > 320) {
      const k = (r - 320) * 0.0025;
      node.vx -= (node.x / r) * k;
      node.vy -= (node.y / r) * k;
      node.vz -= (node.z / r) * k;
    }
  });
}
