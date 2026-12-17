import {
  STARMAP_FLOW_PARTICLE_CAP,
  STARMAP_LABEL_CAP,
  starmapColor,
  starmapLabelBudget,
  starRadius,
  type StarmapPaletteName,
} from '../data/starmap.ts';
import { clamp, type Camera, type GraphLink, type GraphNode } from '../state.ts';

export interface StarmapFlags {
  palette: StarmapPaletteName;
  labels: boolean;
  flow: boolean;
  motion: boolean;
  density: number;
  isolate: boolean;
  layout: 'rank' | 'physics';
}

export interface StarmapStats {
  nodes: number;
  edges: number;
  starsDrawn: number;
  labelsDrawn: number;
  flowEdges: number;
}

const BACKGROUND = '#05070d';
const FLOW_COLOR = 'rgba(190,225,255,';
const EDGE_BASE = 'rgba(132,146,168,0.30)';
const EDGE_ACTIVE = 'rgba(138,216,255,0.62)';
const EDGE_DIM = 'rgba(72,82,100,0.22)';
const ARROW_BASE = '#6f7889';
const ARROW_ACTIVE = '#aecdb6';
const ARROW_DIM = 'rgba(111,120,137,0.5)';

interface StarSprite {
  canvas: HTMLCanvasElement;
  size: number;
}

interface ScreenNode {
  x: number;
  y: number;
  radius: number;
  dim: boolean;
}

let spriteCache = new Map<string, StarSprite>();
let clock = 0;
let lastNow = 0;
let lastSelected: number | null = null;
let flareStarted = 0;
let lastNodeCount = -1;
let revealStarted = 0;
let lastStats: StarmapStats = { nodes: 0, edges: 0, starsDrawn: 0, labelsDrawn: 0, flowEdges: 0 };

const REVEAL_MS = 720;
const RIPPLE_MS = 900;

export function getStarmapStats(): StarmapStats {
  return { ...lastStats };
}

export function resetStarmapRenderer(): void {
  lastSelected = null;
  flareStarted = 0;
  lastNodeCount = -1;
  revealStarted = 0;
  lastNow = 0;
  clock = 0;
  lastStats = { nodes: 0, edges: 0, starsDrawn: 0, labelsDrawn: 0, flowEdges: 0 };
}

function mod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function hexAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  if (value.length !== 6) return `rgba(139,147,163,${alpha})`;
  return `rgba(${parseInt(value.slice(0, 2), 16)},${parseInt(value.slice(2, 4), 16)},${parseInt(value.slice(4, 6), 16)},${alpha})`;
}

function spriteFor(palette: StarmapPaletteName, group: string, radius: number): StarSprite {
  const r = Math.max(3, Math.round(radius));
  const key = `${palette}:${group}:${r}`;
  const cached = spriteCache.get(key);
  if (cached) return cached;
  const color = starmapColor(palette, group);
  const glowRadius = r * 5.2;
  const size = Math.ceil(glowRadius * 2 + 4);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const sprite = canvas.getContext('2d');
  if (!sprite) return { canvas, size };
  const center = size / 2;
  const glow = sprite.createRadialGradient(center, center, 0, center, center, glowRadius);
  glow.addColorStop(0, hexAlpha(color.glow, 0.85));
  glow.addColorStop(0.4, hexAlpha(color.glow, 0.22));
  glow.addColorStop(1, hexAlpha(color.glow, 0));
  sprite.fillStyle = glow;
  sprite.beginPath();
  sprite.arc(center, center, glowRadius, 0, Math.PI * 2);
  sprite.fill();
  const core = sprite.createRadialGradient(center, center, 0, center, center, r * 1.35);
  core.addColorStop(0, hexAlpha(color.core, 1));
  core.addColorStop(0.6, hexAlpha(color.core, 0.92));
  core.addColorStop(0.82, hexAlpha(color.core, 0.45));
  core.addColorStop(1, hexAlpha(color.core, 0));
  sprite.fillStyle = core;
  sprite.beginPath();
  sprite.arc(center, center, r * 1.35, 0, Math.PI * 2);
  sprite.fill();
  const entry = { canvas, size };
  spriteCache.set(key, entry);
  return entry;
}

function neighborSet(selected: number | null, links: readonly GraphLink[]): Set<number> {
  const neighbors = new Set<number>();
  if (selected === null) return neighbors;
  neighbors.add(selected);
  links.forEach(link => {
    if (link.source === selected) neighbors.add(link.target);
    if (link.target === selected) neighbors.add(link.source);
  });
  return neighbors;
}

export function drawStarmap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  nodes: readonly GraphNode[],
  links: readonly GraphLink[],
  cam: Camera,
  selected: number | null,
  hover: number | null,
  flags: StarmapFlags,
  nowMs: number,
): StarmapStats {
  if (flags.motion) {
    const delta = lastNow > 0 ? Math.min(0.05, (nowMs - lastNow) / 1000) : 1 / 60;
    clock += Math.max(0, delta);
  }
  lastNow = nowMs;
  if (selected !== lastSelected) {
    if (selected !== null) flareStarted = nowMs;
    lastSelected = selected;
  }

  const centerX = width / 2;
  const centerY = height / 2;
  const zoom = cam.zoom;
  const isolated = flags.isolate ? neighborSet(selected, links) : null;
  const radiusScale = clamp(zoom, 0.45, 1.5);
  const screen: ScreenNode[] = nodes.map((node, id) => {
    const bobX = flags.motion ? Math.sin(clock * 0.7 + id * 1.7) * 2.2 : 0;
    const bobY = flags.motion ? Math.cos(clock * 0.55 + id * 1.7) * 2.2 : 0;
    const x = flags.layout === 'physics' ? node.x : (node.sx ?? node.x);
    const y = flags.layout === 'physics' ? node.y : (node.sy ?? node.y);
    return {
      x: centerX + x * zoom + cam.x + bobX,
      y: centerY + y * zoom + cam.y + bobY,
      radius: starRadius(node.degree ?? 0) * radiusScale * (0.8 + flags.density * 0.25),
      dim: isolated !== null && !isolated.has(id),
    };
  });

  if (nodes.length !== lastNodeCount) {
    lastNodeCount = nodes.length;
    revealStarted = nowMs;
  }
  const reveal = flags.motion ? clamp((nowMs - revealStarted) / REVEAL_MS, 0, 1) : 1;

  // No decorative starfield, nebula or shooting star: the graph is the only
  // subject on the canvas. `density` now scales node glow instead.
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, width, height);
  const starsDrawn = 0;

  let flowEdges = 0;
  const particlesPerEdge = links.filter(link => link.source === selected).length * 2 <= STARMAP_FLOW_PARTICLE_CAP ? 2 : 1;
  let particlesDrawn = 0;
  links.forEach(link => {
    const a = screen[link.source];
    const b = screen[link.target];
    if (!a || !b) return;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    const normalX = -dy / length;
    const normalY = dx / length;
    const bow = Math.min(46 * zoom, length * 0.13);
    const controlX = (a.x + b.x) / 2 + normalX * bow;
    const controlY = (a.y + b.y) / 2 + normalY * bow;
    const active = selected !== null && (link.source === selected || link.target === selected);
    const dim = (a.dim || b.dim) && !active;
    const outgoing = selected !== null && link.source === selected;

    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    if (reveal < 1) {
      // Draw the curve on rather than popping it in after a rebuild.
      const samples = 14;
      for (let sample = 1; sample <= samples; sample += 1) {
        const t = reveal * (sample / samples);
        const inverse = 1 - t;
        ctx.lineTo(
          inverse * inverse * a.x + 2 * inverse * t * controlX + t * t * b.x,
          inverse * inverse * a.y + 2 * inverse * t * controlY + t * t * b.y,
        );
      }
    } else {
      ctx.quadraticCurveTo(controlX, controlY, b.x, b.y);
    }
    ctx.strokeStyle = dim ? EDGE_DIM : active ? EDGE_ACTIVE : EDGE_BASE;
    ctx.lineWidth = dim ? 0.8 : active ? 1.6 : 1.1;
    ctx.stroke();

    if (outgoing && flags.flow && flags.motion) {
      flowEdges += 1;
      for (let particle = 0; particle < particlesPerEdge && particlesDrawn < STARMAP_FLOW_PARTICLE_CAP; particle += 1) {
        const progress = mod(clock * 0.12 + particle / particlesPerEdge + link.source * 0.13 + link.target * 0.07, 1);
        // A short comet tail: three shrinking dots behind the head.
        for (let tail = 0; tail < 3; tail += 1) {
          const at = progress - tail * 0.014;
          if (at < 0) continue;
          const inverse = 1 - at;
          const x = inverse * inverse * a.x + 2 * inverse * at * controlX + at * at * b.x;
          const y = inverse * inverse * a.y + 2 * inverse * at * controlY + at * at * b.y;
          const fade = (1 - tail / 3) * (0.18 + 0.55 * Math.sin(progress * Math.PI));
          ctx.fillStyle = `${FLOW_COLOR}${fade.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, 1.9 - tail * 0.45, 0, Math.PI * 2);
          ctx.fill();
        }
        particlesDrawn += 1;
      }
    }

    if (reveal < 0.45) return;

    const arrowX = 0.25 * a.x + 0.5 * controlX + 0.25 * b.x;
    const arrowY = 0.25 * a.y + 0.5 * controlY + 0.25 * b.y;
    const unitX = dx / length;
    const unitY = dy / length;
    const head = 6.4;
    const wing = 3.4;
    ctx.beginPath();
    ctx.moveTo(arrowX + unitX * head * 0.5, arrowY + unitY * head * 0.5);
    ctx.lineTo(arrowX - unitX * head - unitY * wing, arrowY - unitY * head + unitX * wing);
    ctx.lineTo(arrowX - unitX * head + unitY * wing, arrowY - unitY * head - unitX * wing);
    ctx.closePath();
    ctx.fillStyle = dim ? ARROW_DIM : active ? ARROW_ACTIVE : ARROW_BASE;
    ctx.fill();
  });

  const elapsed = nowMs - flareStarted;
  const ripple = flags.motion && elapsed >= 0 && elapsed < RIPPLE_MS ? elapsed / RIPPLE_MS : -1;

  screen.forEach((point, id) => {
    const node = nodes[id];
    const sprite = spriteFor(flags.palette, node.group, point.radius);
    // Depth: nearer stars read larger and brighter, giving the flat layout a
    // parallax feel without a second camera.
    const depth = clamp((node.z ?? 0) / 90, -1, 1);
    const depthScale = 1 + depth * 0.16;
    ctx.globalAlpha = point.dim ? 0.24 : 0.88 + (1 - Math.abs(depth)) * 0.12;
    const pulse = flags.motion && (selected === id || !point.dim) ? 1 + 0.04 * Math.sin(clock * 2.8 + id) : 1;
    const size = sprite.size * pulse * depthScale;
    ctx.drawImage(sprite.canvas, point.x - size / 2, point.y - size / 2, size, size);
    ctx.globalAlpha = 1;
    if (selected === id) {
      if (ripple >= 0) {
        // Two rings: an immediate shock front and a slower echo.
        [0, 0.18].forEach((offset, ring) => {
          const progress = ripple - offset;
          if (progress <= 0 || progress >= 1) return;
          ctx.strokeStyle = `rgba(255,255,255,${(ring ? 0.3 : 0.55) * (1 - progress)})`;
          ctx.lineWidth = ring ? 1 : 1.4;
          ctx.beginPath();
          ctx.arc(point.x, point.y, point.radius + 8 + progress * (ring ? 44 : 28), 0, Math.PI * 2);
          ctx.stroke();
        });
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(point.x, point.y, point.radius + 8, 0, Math.PI * 2);
      ctx.stroke();
    } else if (ripple > 0.12 && ripple < 0.85 && !point.dim) {
      const linked = links.some(link =>
        (link.source === selected && link.target === id) ||
        (link.target === selected && link.source === id));
      if (linked) {
        const progress = (ripple - 0.12) / 0.73;
        ctx.strokeStyle = hexAlpha(starmapColor(flags.palette, node.group).core, 0.5 * (1 - progress));
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(point.x, point.y, point.radius + 5 + progress * 16, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (hover === id && !point.dim) {
      ctx.strokeStyle = hexAlpha(starmapColor(flags.palette, node.group).core, 0.65);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(point.x, point.y, point.radius + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  });

  let labelsDrawn = 0;
  const labelCap = Math.min(STARMAP_LABEL_CAP, starmapLabelBudget(zoom));
  if (flags.labels && labelCap > 0) {
    const fontSize = clamp(11 * Math.pow(zoom, 0.3), 8, 13);
    ctx.textAlign = 'center';
    ctx.font = `${fontSize.toFixed(1)}px Inter, ui-sans-serif, system-ui, sans-serif`;
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 4;
    const placed: Array<{ x: number; y: number; width: number }> = [];
    const lineHeight = fontSize + 2;
    const step = lineHeight + 2;
    const tries = [0, step, -step, 2 * step, -2 * step, 3 * step];
    const order = nodes.map((_, id) => id).sort((a, b) =>
      (nodes[b].degree ?? 0) - (nodes[a].degree ?? 0) || a - b);
    for (const id of order) {
      if (labelsDrawn >= labelCap) break;
      const point = screen[id];
      if (!point || point.dim) continue;
      if (point.x < -20 || point.y < -20 || point.x > width + 20 || point.y > height + 20) continue;
      const node = nodes[id];
      const label = node.label.length > 26 ? `${node.label.slice(0, 25)}…` : node.label;
      const labelWidth = ctx.measureText(label).width;
      const anchorX = point.x;
      const anchorY = point.y + point.radius + fontSize + 3;
      let y = anchorY;
      for (const offset of tries) {
        const candidate = anchorY + offset;
        const clear = placed.every(item =>
          Math.abs(anchorX - item.x) >= (labelWidth + item.width) / 2 + 4 ||
          Math.abs(candidate - item.y) >= lineHeight + 2);
        if (clear) { y = candidate; break; }
      }
      placed.push({ x: anchorX, y, width: labelWidth });
      ctx.fillStyle = hexAlpha(starmapColor(flags.palette, node.group).label, 1);
      ctx.fillText(label, anchorX, y);
      labelsDrawn += 1;
    }
    ctx.shadowBlur = 0;
  }

  lastStats = { nodes: nodes.length, edges: links.length, starsDrawn, labelsDrawn, flowEdges };
  return { ...lastStats };
}
