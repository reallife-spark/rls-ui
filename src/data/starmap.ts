import type { GraphLink } from '../state.ts';

/** Star-map palette preset. `wayfinder` is the approved look; `token` uses gh-* hues. */
export type StarmapPaletteName = 'wayfinder' | 'token';

export interface StarmapColor {
  core: string;
  glow: string;
  label: string;
}

export interface StarmapPoint { x: number; y: number }

export interface StarmapLayoutOptions {
  seed?: number;
  iterations?: number;
  ringBase?: number;
  ringStep?: number;
  jitter?: number;
  repulsion?: number;
  spring?: number;
  rest?: number;
  radial?: number;
}

export interface CameraFitOptions {
  padding?: number;
  topInset?: number;
  bottomInset?: number;
  minZoom?: number;
  maxZoom?: number;
}

export interface StarmapCameraFit { x: number; y: number; zoom: number }

export const STARMAP_GROUPS = ['md', 'ts', 'go', 'py', 'json', 'html', 'other'] as const;

/** Ported from the approved prototype and the wayfinder-maps reference (MIT, c252110). */
export const STARMAP_PALETTES: Record<StarmapPaletteName, Record<string, StarmapColor>> = {
  wayfinder: {
    md: { core: '#b9d6c4', glow: '#5b9077', label: '#a2c1ac' },
    ts: { core: '#8ad8ff', glow: '#2f9be0', label: '#b3e5ff' },
    go: { core: '#ffd873', glow: '#ffb020', label: '#ffe6a0' },
    py: { core: '#e2c3c3', glow: '#9a6f6f', label: '#d0b3b3' },
    json: { core: '#7d7789', glow: '#4a4550', label: '#8a8496' },
    html: { core: '#ffb3a7', glow: '#d0654f', label: '#ffc9bf' },
    other: { core: '#8b93a3', glow: '#525a69', label: '#aeb5c2' },
  },
  token: {
    md: { core: '#bc8cff', glow: '#6e3ba8', label: '#d7bcff' },
    ts: { core: '#58a6ff', glow: '#1f5fa8', label: '#a9d0ff' },
    go: { core: '#3fb950', glow: '#1f6b2f', label: '#9be3a8' },
    py: { core: '#d29922', glow: '#7a5410', label: '#f0cf82' },
    json: { core: '#8b949e', glow: '#3a424d', label: '#c3cad3' },
    html: { core: '#f78166', glow: '#8f3a2b', label: '#ffb3a1' },
    other: { core: '#8b949e', glow: '#3a424d', label: '#c3cad3' },
  },
};

export function starmapColor(palette: StarmapPaletteName, group: string): StarmapColor {
  return STARMAP_PALETTES[palette][group] || STARMAP_PALETTES[palette].other;
}

/** Undirected degree used for the star radius; parallel edges count independently. */
export function nodeDegrees(count: number, links: readonly GraphLink[]): number[] {
  const degrees = new Array<number>(count).fill(0);
  links.forEach(link => {
    if (link.source >= 0 && link.source < count) degrees[link.source] += 1;
    if (link.target >= 0 && link.target < count) degrees[link.target] += 1;
  });
  return degrees;
}

export const MAX_STARMAP_RANK = 5;

/**
 * Longest-path depth from directed edges, with a cycle guard: an edge back into
 * the active path contributes no depth. Memoized so dense 300-node graphs stay
 * linear in the edge count after the first visit.
 */
export function nodeRanks(count: number, links: readonly GraphLink[], cap = MAX_STARMAP_RANK): number[] {
  const incoming: number[][] = Array.from({ length: count }, () => []);
  links.forEach(link => {
    if (link.source < 0 || link.source >= count || link.target < 0 || link.target >= count) return;
    incoming[link.target].push(link.source);
  });
  const ranks = new Array<number>(count).fill(0);
  const done = new Array<boolean>(count).fill(false);
  const visiting = new Array<boolean>(count).fill(false);
  const visit = (id: number): number => {
    if (done[id]) return ranks[id];
    if (visiting[id]) return -1;
    visiting[id] = true;
    let rank = 0;
    for (const from of incoming[id]) {
      const parent = visit(from);
      if (parent >= 0) rank = Math.max(rank, parent + 1);
    }
    visiting[id] = false;
    ranks[id] = Math.min(cap, rank);
    done[id] = true;
    return ranks[id];
  };
  for (let id = 0; id < count; id += 1) visit(id);
  return ranks;
}

/** Deterministic PRNG used for layout and starfield positions. */
export function mulberry32(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clampNumber(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/**
 * Rank-biased force layout ported from the reference. Nodes start on
 * rank-rings, repel each other, spring along edges and are pulled back to their
 * ring. The result is deterministic for a given seed and edge set.
 */
export function rankBiasedLayout(
  count: number,
  links: readonly GraphLink[],
  ranks: readonly number[],
  options: StarmapLayoutOptions = {},
): StarmapPoint[] {
  if (count <= 0) return [];
  const {
    seed = 1337,
    iterations = count > 160 ? 140 : 320,
    ringBase = 120,
    ringStep = 118,
    jitter = 54,
    repulsion = 9000,
    spring = 0.02,
    rest = 128,
    radial = 0.05,
  } = options;
  const ring = (rank: number) => ringBase + rank * ringStep;
  const random = mulberry32(seed);
  const points = Array.from({ length: count }, (_, id) => {
    const angle = random() * Math.PI * 2;
    const distance = ring(ranks[id] ?? 0) + (random() - 0.5) * jitter;
    return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance };
  });
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    for (let i = 0; i < count; i += 1) {
      const a = points[i];
      for (let j = i + 1; j < count; j += 1) {
        const b = points[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy || 0.01;
        const distance = Math.sqrt(d2);
        const force = repulsion / d2;
        const ux = dx / distance;
        const uy = dy / distance;
        a.x += ux * force; a.y += uy * force;
        b.x -= ux * force; b.y -= uy * force;
      }
    }
    links.forEach(link => {
      const a = points[link.source];
      const b = points[link.target];
      if (!a || !b) return;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const distance = Math.hypot(dx, dy) || 0.01;
      const force = (distance - rest) * spring;
      const ux = dx / distance;
      const uy = dy / distance;
      a.x += ux * force; a.y += uy * force;
      b.x -= ux * force; b.y -= uy * force;
    });
    points.forEach((point, id) => {
      const distance = Math.hypot(point.x, point.y) || 0.01;
      const force = (ring(ranks[id] ?? 0) - distance) * radial;
      point.x += (point.x / distance) * force;
      point.y += (point.y / distance) * force;
    });
  }
  return points;
}

export function starRadius(degree: number): number {
  return 4.6 + Math.min(3.2, Math.max(0, degree) * 0.55);
}

/** Screen-space camera fit shared by the renderer and the recenter control. */
export function fitStarmapCamera(
  points: readonly StarmapPoint[],
  width: number,
  height: number,
  options: CameraFitOptions = {},
): StarmapCameraFit {
  if (!points.length) return { x: 0, y: 0, zoom: 1 };
  const {
    padding = 90, topInset = 54, bottomInset = 72, minZoom = 0.15, maxZoom = 1.4,
  } = options;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  points.forEach(point => {
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
  });
  minX -= padding; minY -= padding; maxX += padding; maxY += padding;
  const spanX = Math.max(1, maxX - minX);
  const availableHeight = Math.max(160, height - topInset - bottomInset);
  const spanY = Math.max(1, maxY - minY);
  const zoom = clampNumber(Math.min((width - 40) / spanX, availableHeight / spanY), minZoom, maxZoom);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  return {
    x: -centerX * zoom,
    y: topInset + availableHeight / 2 - height / 2 - centerY * zoom,
    zoom,
  };
}

/** Density multiplies the base star count; callers seed ceil(base * 1.6) stars. */
export function starmapStarCount(base: number, density: number): number {
  const factor = Number.isFinite(density) ? clampNumber(density, 0.2, 1.6) : 1;
  return Math.floor(base * factor);
}

export const STARMAP_LABEL_ZOOM = 0.22;
export const STARMAP_LABEL_CAP = 80;
export const STARMAP_FLOW_PARTICLE_CAP = 120;

/** Hide labels when zoomed out; scale the label budget with zoom up to the hard cap. */
export function starmapLabelBudget(zoom: number): number {
  if (zoom < STARMAP_LABEL_ZOOM) return 0;
  return Math.min(STARMAP_LABEL_CAP, Math.max(16, Math.round(STARMAP_LABEL_CAP * clampNumber(zoom, 0, 1))));
}

/**
 * The renderer falls back to the classic 2D path only on sustained overruns.
 * Samples above 250 ms are tab-resume gaps, not frames, and are ignored.
 */
export function shouldFallback(samples: readonly number[], budgetMs = 33, minSamples = 60): boolean {
  const valid = samples.filter(sample => sample > 0 && sample <= 250);
  if (valid.length < minSamples) return false;
  const average = valid.reduce((sum, sample) => sum + sample, 0) / valid.length;
  return average > budgetMs;
}

export interface StarmapFixtureNode {
  path: string;
  label: string;
  group: string;
}

export interface StarmapFixtureLink {
  source: string;
  target: string;
}

/** Deterministic 26/300-node fixture for the visual check and smoke harness. */
export function starmapFixture(count: number): { nodes: StarmapFixtureNode[]; links: StarmapFixtureLink[] } {
  const total = Math.max(0, Math.floor(count));
  const groups = ['md', 'ts', 'go', 'py', 'json', 'html'];
  const nodes = Array.from({ length: total }, (_, id) => {
    const group = groups[id % groups.length];
    const name = `star-${String(id + 1).padStart(3, '0')}.${group}`;
    return { path: `fixture/${name}`, label: name, group };
  });
  const links: StarmapFixtureLink[] = [];
  if (total > 1) {
    for (let id = 1; id < total; id += 1) {
      links.push({ source: nodes[id - 1].path, target: nodes[id].path });
    }
    for (let id = 0; id < total; id += 1) {
      const target = (id * 7 + 3) % total;
      if (target === id) continue;
      links.push({ source: nodes[id].path, target: nodes[target].path });
    }
    // Two deliberate back-edges keep the cycle guard exercised in the fixture.
    links.push({ source: nodes[total - 1].path, target: nodes[0].path });
    if (total > 3) links.push({ source: nodes[2].path, target: nodes[total - 1].path });
  }
  return { nodes, links };
}
