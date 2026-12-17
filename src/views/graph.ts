import { graphPaneMarkup } from './markup.ts';
import {
  MAX_3D_NODES, MAX_PHYSICS_NODES, advanceSpatialTransition, applyGraphModel, beginSpatialTransition,
  cameraPlaneDelta, fit3DTarget, fit3DView, fitStarmapView, graphClusterState, orbitFromDelta, physicsAllowed,
  physicsStep, project, starmapFitTarget,
} from '../data/graph-data.ts';
import {
  CAMERA_DEFAULT, STARMAP_DENSITY_MAX, STARMAP_DENSITY_MIN, TOKEN_CHOICES, clampStarmapDensity,
  clampZoom, formatZoom, resolveGraphStyle, resolveStarmapStyle, tokenColor, withAlpha,
} from '../data/graph-style.ts';
import { shouldFallback } from '../data/starmap.ts';
import { getRepoRegistry } from '../data/repo-store.ts';
import { drawStarmap, getStarmapStats, resetStarmapRenderer } from './starmap-renderer.ts';
import {
  BASE_CONFIG, clearGraphRepoOverride, currentConfig, setGraphStyleOverride, setStarmapStyleOverride,
} from '../persistence.ts';
import { clamp, escapeHtml, events, state } from '../state.ts';
import type { GraphStyle, StarmapStyle, ViewContext } from '../types.ts';

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let dpr = 1;
let raf = 0;
let unsubscribeStats: (() => void) | null = null;
let unsubscribeLayout: (() => void) | null = null;
let unsubscribeStyle: (() => void) | null = null;
let unsubscribeDaemon: (() => void) | null = null;
/** Eased camera goal: selection fly-to and recenter glide instead of jumping. */
let camTarget: { x: number; y: number; zoom: number } | null = null;
/** A press that never moved is a select-click, and only then does the camera fly. */
let pendingFly: { id: number; x: number; y: number } | null = null;
/** Orbit momentum after a 3D drag, in screen-delta units. */
const orbitInertia = { dx: 0, dy: 0 };
let orbitFlying = false;
let refit3DAfterTransition = false;
let unsubscribeRepo: (() => void) | null = null;
let lastNodePoint: { x: number; y: number } | null = null;
let frameSamples: number[] = [];
let lastFrameAt = 0;
let frameMs = 0;
let style: GraphStyle = resolveGraphStyle(state.repo);
let starmapStyle: StarmapStyle = resolveStarmapStyle(state.repo);
let theme: Record<string, string> = currentConfig().theme;
let styleRoot: HTMLElement | null = null;
const activePointers = new Map<number, { x: number; y: number }>();
let lastPinchDistance = 0;

function syncIsolateButton(): void {
  const button = document.getElementById('btn-toggle-orphans');
  if (button) button.setAttribute('aria-pressed', String(state.isolateSelected));
  const dot = document.getElementById('isolate-state-dot');
  if (!dot) return;
  dot.classList.toggle('bg-gh-purple', state.isolateSelected);
  dot.classList.toggle('bg-gh-muted', !state.isolateSelected);
}

const COLOR_FIELDS: Array<[keyof GraphStyle, string]> = [
  ['nodeColor', 'Node colour'],
  ['selectedColor', 'Selected / hover'],
  ['mutedColor', 'Isolated / dim'],
  ['edgeColor', 'Edges'],
  ['edgeHighlight', 'Highlighted edge'],
  ['labelColor', 'Classic labels'],
  ['background', 'Background'],
  ['nodeFill', 'Dimmed node fill'],
  ['border', 'Borders'],
];
const NUMBER_FIELDS: Array<[keyof GraphStyle, string, number, number, number]> = [
  ['nodeSize', 'Node size', 3, 12, 0.5],
  ['edgeWidth', 'Edge width', 0.4, 3, 0.1],
  ['labelSize', 'Label size', 8, 16, 1],
];

export function starmapDiagnostics(): ReturnType<typeof getStarmapStats> & {
  fallback: boolean;
  frameMs: number;
  samples: number;
  layout: 'rank' | 'physics';
} {
  return {
    ...getStarmapStats(),
    fallback: state.starmapFallback,
    frameMs: Math.round(frameMs * 10) / 10,
    samples: frameSamples.length,
    layout: state.starmapLayout,
  };
}

/** Repo chips mirror the Files pane scope switch, so the graph can retarget
 *  without leaving the canvas. */
function renderRepoChips(): void {
  const container = document.getElementById('graph-repo-chips');
  if (!container) return;
  const repos = getRepoRegistry();
  if (repos.length === 0) {
    container.classList.add('hidden');
    container.replaceChildren();
    return;
  }
  container.classList.remove('hidden');
  container.innerHTML = repos.map(repo => {
    const active = repo.id === state.repo;
    const tone = active ? 'bg-gh-accent text-gh-bg border-gh-accent' : 'bg-gh-bg text-gh-muted border-gh-border hover:text-gh-text';
    return `<button type="button" data-graph-repo="${escapeHtml(repo.id)}" class="px-2 py-0.5 rounded border text-[10px] whitespace-nowrap ${tone}">${escapeHtml(repo.label)}</button>`;
  }).join('');
  if (container.dataset.wired !== 'true') {
    container.dataset.wired = 'true';
    container.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLElement>('[data-graph-repo]');
      if (!button) return;
      const id = button.dataset.graphRepo;
      if (id && id !== state.repo) events.emit('repo:switch', id);
    });
  }
}

/** Explain a degraded graph instead of silently dropping or freezing nodes. */
function updateClusterNote(): void {
  const note = document.getElementById('graph-cluster-note');
  if (!note) return;
  const cluster = graphClusterState();
  const messages: string[] = [];
  if (cluster.clustered && state.graphMode === '3d') {
    messages.push(`3D clusters ${cluster.total} → ${state.nodes.length} stars (${cluster.clusters.length} groups, ${MAX_3D_NODES} cap)`);
  }
  if (state.graphMode === '2d' && state.starmapLayout === 'physics' && !physicsAllowed()) {
    messages.push(`Physics off above ${MAX_PHYSICS_NODES} nodes — showing the rank layout`);
  }
  if (messages.length === 0) {
    note.classList.add('hidden');
    note.textContent = '';
    return;
  }
  note.textContent = messages.join(' · ');
  note.classList.remove('hidden');
}

function resetFrameBudget(): void {  frameSamples = [];
  frameMs = 0;
  lastFrameAt = 0;
  state.starmapFallback = false;
}

function clearDragState(pointerId = state.dragPointerId): void {
  state.dragNode = null;
  state.dragOrbit = null;
  state.dragPointerId = null;
  lastNodePoint = null;
  if (canvas) {
    canvas.style.cursor = 'grab';
    if (pointerId !== null) {
      try { canvas.releasePointerCapture(pointerId); } catch { /* not captured */ }
    }
  }
}

function resizeCanvas(): void {
  canvas = canvas || document.getElementById('graph-canvas') as HTMLCanvasElement | null;
  if (!canvas) return;
  const wrapper = document.getElementById('canvas-wrapper');
  const width = Math.max(1, wrapper?.clientWidth || 800);
  const height = Math.max(1, wrapper?.clientHeight || 480);
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  ctx = canvas.getContext('2d');
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function applyZoom(next: number): void {
  camTarget = null;
  state.cam.zoom = clampZoom(next);
  const readout = document.getElementById('zoom-readout');
  if (readout) readout.textContent = formatZoom(state.cam.zoom);
}

function syncZoomReadout(): void {
  const readout = document.getElementById('zoom-readout');
  if (readout) readout.textContent = formatZoom(state.cam.zoom);
}

/** Glide the camera towards its goal; the loop calls this once per frame. */
function easeCamera(): void {
  if (!camTarget) return;
  const ease = 0.16;
  state.cam.x += (camTarget.x - state.cam.x) * ease;
  state.cam.y += (camTarget.y - state.cam.y) * ease;
  state.cam.zoom += (camTarget.zoom - state.cam.zoom) * ease;
  syncZoomReadout();
  if (Math.abs(camTarget.x - state.cam.x) < 0.4 &&
      Math.abs(camTarget.y - state.cam.y) < 0.4 &&
      Math.abs(camTarget.zoom - state.cam.zoom) < 0.0015) {
    state.cam.x = camTarget.x;
    state.cam.y = camTarget.y;
    state.cam.zoom = camTarget.zoom;
    camTarget = null;
  }
}

/** 3D orbit keeps spinning briefly after the pointer is released, then damps. */
function driftOrbit(): void {
  if (state.dragOrbit) return;
  if (orbitFlying && Math.abs(orbitInertia.dx) < 1 && Math.abs(orbitInertia.dy) < 1) {
    orbitFlying = false;
    orbitInertia.dx = 0;
    orbitInertia.dy = 0;
  }
  if (!orbitFlying) return;
  const orbit = orbitFromDelta(state.cam, orbitInertia.dx, orbitInertia.dy);
  state.cam.rotX = orbit.rotX;
  state.cam.rotY = orbit.rotY;
  orbitInertia.dx *= 0.94;
  orbitInertia.dy *= 0.94;
}

/** Bring an off-centre selection into the calm middle without yanking the view. */
function flyToNode(node: typeof state.nodes[number]): void {
  if (state.graphMode !== '2d' || state.starmapLayout !== 'rank') return;
  const projected = project(node);
  const width = (canvas?.width ?? 800) / dpr;
  const height = (canvas?.height ?? 480) / dpr;
  const calmX = width * 0.32;
  const calmY = height * 0.3;
  if (Math.abs(projected.x) <= calmX && Math.abs(projected.y) <= calmY) return;
  camTarget = {
    x: state.cam.x - projected.x,
    y: state.cam.y - projected.y,
    zoom: Math.max(state.cam.zoom, 0.9),
  };
}

export function setGraphMode(mode: '2d' | '3d'): void {
  state.graphMode = mode;
  camTarget = null;
  orbitFlying = false;
  orbitInertia.dx = 0;
  orbitInertia.dy = 0;
  pendingFly = null;
  if (mode === '2d') {
    clearDragState();
    resetFrameBudget();
  } else {
    state.cam = { x: 0, y: 0, zoom: 1, rotX: 0.35, rotY: 0.45 };
  }
  const two = document.getElementById('btn-mode-2d')!;
  const three = document.getElementById('btn-mode-3d')!;
  two.className = `px-2 py-0.5 text-[10px] font-semibold ${mode === '2d' ? 'bg-gh-accent text-gh-bg' : 'text-gh-muted hover:text-gh-text'}`;
  three.className = `px-2 py-0.5 text-[10px] font-semibold ${mode === '3d' ? 'bg-gh-accent text-gh-bg' : 'text-gh-muted hover:text-gh-text'}`;
  const hint = document.getElementById('hud-mode-hint');
  if (hint) hint.textContent = mode === '3d'
    ? '3D orbit · Drag nodes · Scroll or pinch zoom'
    : 'Starmap · Drag nodes · Scroll or pinch zoom · Click to focus';
  // Capture the 2D positions before the model reseeds into the 3D shell.
  const previous = state.nodes.map(node => ({ x: node.x, y: node.y, z: node.z }));
  applyGraphModel();
  resetStarmapRenderer();
  updateClusterNote();
  if (mode === '3d') {
    const width = (canvas?.width ?? 800) / dpr;
    const height = (canvas?.height ?? 480) / dpr;
    fit3DView(width, height);
    beginSpatialTransition(previous);
  }
  applyZoom(state.cam.zoom);
  refit3DAfterTransition = mode === '3d';
  requestAnimationFrame(() => {
    resizeCanvas();
    if (mode === '2d') fitCurrentView();
  });
}

function syncStyle(rebuildPanel = false): void {
  style = resolveGraphStyle(state.repo);
  starmapStyle = resolveStarmapStyle(state.repo);
  theme = currentConfig().theme;
  const layoutChanged = state.starmapLayout !== starmapStyle.layout;
  state.starmapPalette = starmapStyle.palette;
  state.starmapLabels = starmapStyle.labels;
  state.starmapFlow = starmapStyle.flow;
  state.starmapDensity = clampStarmapDensity(starmapStyle.density);
  state.starmapMotion = starmapStyle.motion && !state.prefersReducedMotion;
  state.starmapLayout = starmapStyle.layout;
  const pane = styleRoot?.querySelector<HTMLElement>('#pane-graph');
  if (pane) {
    pane.style.backgroundColor = tokenColor(style.background, theme);
    pane.style.borderColor = tokenColor(style.border, theme);
  }
  if (state.graphMode !== style.mode) setGraphMode(style.mode);
  state.isolateSelected = style.isolate;
  syncIsolateButton();
  if (layoutChanged && state.graphMode === '2d') {
    resetFrameBudget();
    requestAnimationFrame(() => {
      resizeCanvas();
      fitCurrentView();
    });
  }
  applyZoom(state.cam.zoom);
  if (rebuildPanel) buildStylePanel();
}

function persistStyle(patch: Partial<GraphStyle>): void {
  const scope = styleRoot?.querySelector<HTMLSelectElement>('#graph-style-scope');
  const repo = scope?.value || null;
  setGraphStyleOverride(patch, repo);
  syncStyle();
}

function persistStarmap(patch: Partial<StarmapStyle>): void {
  const scope = styleRoot?.querySelector<HTMLSelectElement>('#graph-style-scope');
  const repo = scope?.value || null;
  setStarmapStyleOverride(patch, repo);
  syncStyle();
}

function buildStylePanel(): void {
  const panel = styleRoot?.querySelector<HTMLElement>('#graph-style-panel');
  if (!panel) return;
  const scope = panel.querySelector<HTMLSelectElement>('#graph-style-scope');
  const controls = panel.querySelector<HTMLElement>('#graph-style-controls');
  if (!scope || !controls) return;

  const selected = scope.value;
  scope.innerHTML = `<option value="">Global defaults</option>` +
    `<option value="${state.repo}">${state.repo} override</option>`;
  scope.value = [...scope.options].some(option => option.value === selected) ? selected : '';
  const repo = scope.value || null;
  const value = <K extends keyof GraphStyle>(key: K): GraphStyle[K] =>
    (repo ? style[key] : BASE_CONFIG.graph.defaults[key]) as GraphStyle[K];
  const starValue = <K extends keyof StarmapStyle>(key: K): StarmapStyle[K] =>
    (repo ? starmapStyle[key] : BASE_CONFIG.graph.starmap.defaults[key]) as StarmapStyle[K];
  const selectRow = (key: keyof GraphStyle, label: string) => {
    const current = String(value(key));
    const options = TOKEN_CHOICES[String(key)].map(name =>
      `<option value="${name}" ${name === current ? 'selected' : ''}>${name}</option>`).join('');
    return `<label class="flex items-center justify-between gap-2">
      <span class="text-gh-muted">${label}</span>
      <select data-style-key="${key}" class="bg-gh-bg border border-gh-border rounded px-1 py-0.5 w-32">${options}</select>
    </label>`;
  };
  const numberRow = (key: keyof GraphStyle, label: string, min: number, max: number, step: number) => {
    const current = Number(value(key));
    return `<label class="flex items-center justify-between gap-2">
      <span class="text-gh-muted">${label}</span>
      <span class="flex items-center gap-1">
        <input type="range" min="${min}" max="${max}" step="${step}" value="${current}" data-style-key="${key}" class="w-24 accent-gh-accent" />
        <span data-style-value="${key}" class="text-gh-accent w-6 text-right">${current}</span>
      </span>
    </label>`;
  };
  const starSelect = (key: 'palette' | 'layout', label: string, choices: Array<[string, string]>) => {
    const current = String(starValue(key));
    const options = choices.map(([option, text]) =>
      `<option value="${option}" ${option === current ? 'selected' : ''}>${text}</option>`).join('');
    return `<label class="flex items-center justify-between gap-2">
      <span class="text-gh-muted">${label}</span>
      <select data-star-key="${key}" class="bg-gh-bg border border-gh-border rounded px-1 py-0.5 w-32">${options}</select>
    </label>`;
  };
  const starToggle = (key: 'motion' | 'labels' | 'flow', label: string) =>
    `<label class="flex items-center justify-between gap-2">
      <span class="text-gh-muted">${label}</span>
      <input type="checkbox" data-star-key="${key}" ${starValue(key) ? 'checked' : ''} class="accent-gh-accent" />
    </label>`;
  const density = Number(starValue('density'));

  controls.innerHTML = [
    `<div class="font-semibold text-gh-text">Star map</div>`,
    starSelect('palette', 'Palette', [['wayfinder', 'Wayfinder'], ['token', 'Token']]),
    `<label class="flex items-center justify-between gap-2">
      <span class="text-gh-muted">Node glow</span>
      <span class="flex items-center gap-1">
        <input type="range" min="${STARMAP_DENSITY_MIN}" max="${STARMAP_DENSITY_MAX}" step="0.1" value="${density}" data-star-key="density" class="w-24 accent-gh-accent" />
        <span data-star-value="density" class="text-gh-accent w-6 text-right">${density}</span>
      </span>
    </label>`,
    starToggle('motion', 'Motion'),
    starToggle('labels', 'Star labels'),
    starToggle('flow', 'Edge flow'),
    starSelect('layout', 'Layout', [['rank', 'Rank'], ['physics', 'Physics']]),
    `<label class="flex items-center justify-between gap-2">
      <span class="text-gh-muted">Mode</span>
      <select data-style-key="mode" class="bg-gh-bg border border-gh-border rounded px-1 py-0.5 w-32">
        <option value="2d" ${value('mode') === '2d' ? 'selected' : ''}>Starmap</option>
        <option value="3d" ${value('mode') === '3d' ? 'selected' : ''}>3D</option>
      </select>
    </label>`,
    `<label class="flex items-center justify-between gap-2">
      <span class="text-gh-muted">Isolate</span>
      <input type="checkbox" data-style-key="isolate" ${value('isolate') ? 'checked' : ''} class="accent-gh-accent" />
    </label>`,
    `<div class="pt-1.5 mt-1.5 border-t border-gh-border font-semibold text-gh-text">Classic style</div>`,
    ...COLOR_FIELDS.map(([key, label]) => selectRow(key, label)),
    ...NUMBER_FIELDS.map(([key, label, min, max, step]) => numberRow(key, label, min, max, step)),
    `<label class="flex items-center justify-between gap-2">
      <span class="text-gh-muted">Classic labels</span>
      <input type="checkbox" data-style-key="labels" ${value('labels') ? 'checked' : ''} class="accent-gh-accent" />
    </label>`,
  ].join('');

  scope.onchange = () => buildStylePanel();
  controls.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-style-key]').forEach(input => {
    input.onchange = () => {
      const key = input.dataset.styleKey as keyof GraphStyle;
      let patch: Partial<GraphStyle>;
      if (input instanceof HTMLInputElement && input.type === 'checkbox') {
        patch = { [key]: input.checked } as Partial<GraphStyle>;
      } else if (input instanceof HTMLInputElement && input.type === 'range') {
        const number = Number(input.value);
        const output = controls.querySelector<HTMLElement>(`[data-style-value="${key}"]`);
        if (output) output.textContent = String(number);
        patch = { [key]: number } as Partial<GraphStyle>;
      } else {
        patch = { [key]: input.value } as Partial<GraphStyle>;
      }
      persistStyle(patch);
    };
  });
  controls.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-star-key]').forEach(input => {
    input.onchange = () => {
      const key = input.dataset.starKey as keyof StarmapStyle;
      let patch: Partial<StarmapStyle>;
      if (input instanceof HTMLInputElement && input.type === 'checkbox') {
        patch = { [key]: input.checked } as Partial<StarmapStyle>;
      } else if (input instanceof HTMLInputElement && input.type === 'range') {
        const number = clampStarmapDensity(Number(input.value));
        const output = controls.querySelector<HTMLElement>(`[data-star-value="${key}"]`);
        if (output) output.textContent = String(number);
        patch = { [key]: number } as Partial<StarmapStyle>;
      } else {
        patch = { [key]: input.value } as Partial<StarmapStyle>;
      }
      persistStarmap(patch);
    };
  });
}

function isNeighbor(id: number): boolean {
  if (!state.isolateSelected || state.selectedNode === null) return true;
  if (id === state.selectedNode) return true;
  return state.links.some(link =>
    (link.source === state.selectedNode && link.target === id) ||
    (link.target === state.selectedNode && link.source === id));
}

function drawClassic2d(): void {
  if (!ctx || !canvas || !canvas.isConnected) return;
  const width = canvas.width / dpr, height = canvas.height / dpr;
  ctx.textAlign = 'left';
  ctx.clearRect(0, 0, width, height);
  const cx = width / 2, cy = height / 2;
  const projected = state.nodes.map(project);
  const edge = tokenColor(style.edgeColor, theme);
  const highlight = tokenColor(style.edgeHighlight, theme);
  const muted = tokenColor(style.mutedColor, theme);
  const fill = tokenColor(style.nodeFill, theme);
  const base = tokenColor(style.nodeColor, theme);
  const selected = tokenColor(style.selectedColor, theme);
  const label = tokenColor(style.labelColor, theme);

  state.links.forEach(link => {
    const a = projected[link.source], b = projected[link.target];
    if (!a || !b) return;
    const dim = !isNeighbor(link.source) || !isNeighbor(link.target);
    ctx!.beginPath();
    ctx!.moveTo(cx + a.x, cy + a.y);
    ctx!.lineTo(cx + b.x, cy + b.y);
    ctx!.strokeStyle = dim ? withAlpha(muted, 0.18)
      : link.source === state.selectedNode ? withAlpha(highlight, 0.8) : withAlpha(edge, 0.45);
    ctx!.lineWidth = dim ? Math.max(0.4, style.edgeWidth * 0.45) : style.edgeWidth;
    ctx!.stroke();
    if (!dim) {
      const mx = cx + (a.x + b.x) / 2, my = cy + (a.y + b.y) / 2;
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      ctx!.beginPath();
      ctx!.moveTo(mx, my);
      ctx!.lineTo(mx - 6 * Math.cos(angle - 0.5), my - 6 * Math.sin(angle - 0.5));
      ctx!.lineTo(mx - 6 * Math.cos(angle + 0.5), my - 6 * Math.sin(angle + 0.5));
      ctx!.closePath();
      ctx!.fillStyle = withAlpha(highlight, 0.8);
      ctx!.fill();
    }
  });

  projected.map((point, index) => ({ point, index })).sort((a, b) => a.point.depth - b.point.depth).forEach(({ point, index }) => {
    const node = state.nodes[index];
    const radius = clamp(style.nodeSize * point.scale, 3, 12);
    const dim = !isNeighbor(node.id);
    const highlighted = node.id === state.selectedNode || node.id === state.hoverNode?.id;
    ctx!.beginPath();
    ctx!.arc(cx + point.x, cy + point.y, radius, 0, Math.PI * 2);
    ctx!.fillStyle = withAlpha(fill, dim ? 0.5 : 1);
    ctx!.fill();
    ctx!.strokeStyle = withAlpha(dim ? muted : base, dim ? 0.6 : 0.95);
    ctx!.lineWidth = highlighted ? 2 : 1.1;
    ctx!.stroke();
    if (highlighted) {
      ctx!.strokeStyle = selected;
      ctx!.lineWidth = 2;
      ctx!.stroke();
    }
    if (style.labels && !dim && point.scale > 0.55) {
      ctx!.fillStyle = label;
      ctx!.font = `${style.labelSize}px "JetBrains Mono", monospace`;
      ctx!.fillText(node.label, cx + point.x + radius + 4, cy + point.y + 3);
    }
  });
}

function fitCurrentView(): void {
  if (!canvas) return;
  fitStarmapView(canvas.width / dpr, canvas.height / dpr);
  applyZoom(state.cam.zoom);
}

function drawGraph(nowMs: number): void {
  if (!ctx || !canvas || !canvas.isConnected) return;
  if (state.graphMode === '3d' || state.starmapFallback) {
    drawClassic2d();
    return;
  }
  const width = canvas.width / dpr, height = canvas.height / dpr;
  drawStarmap(ctx, width, height, state.nodes, state.links, state.cam, state.selectedNode, state.hoverNode?.id ?? null, {
    palette: state.starmapPalette,
    labels: state.starmapLabels,
    flow: state.starmapFlow,
    motion: state.starmapMotion,
    density: state.starmapDensity,
    isolate: state.isolateSelected,
    layout: state.starmapLayout === 'physics' && !physicsAllowed() ? 'rank' : state.starmapLayout,
  }, nowMs);
}

function animationLoop(now: number): void {
  if (canvas?.isConnected) {
    const delta = lastFrameAt > 0 ? now - lastFrameAt : 0;
    lastFrameAt = now;
    const transitioning = advanceSpatialTransition(delta);
    if (!transitioning && refit3DAfterTransition) {
      refit3DAfterTransition = false;
      fit3DView(canvas!.width / dpr, canvas!.height / dpr);
      applyZoom(state.cam.zoom);
    }
    if (!transitioning && (state.graphMode === '3d' || (state.graphMode === '2d' && state.starmapLayout === 'physics')) && physicsAllowed()) {
      physicsStep();
    }
    easeCamera();
    driftOrbit();
    if (state.graphMode === '2d' && !state.starmapFallback && delta > 0 && delta <= 250) {
      frameSamples.push(delta);
      if (frameSamples.length > 120) frameSamples.splice(0, frameSamples.length - 120);
      frameMs = frameSamples.reduce((sum, sample) => sum + sample, 0) / frameSamples.length;
      if (shouldFallback(frameSamples)) {
        state.starmapFallback = true;
        frameSamples = [];
      }
    }
    drawGraph(now);
  }
  raf = requestAnimationFrame(animationLoop);
}

export function updateGraphStats(): void {
  const stats = document.getElementById('graph-stats');
  if (stats) stats.textContent = `${state.nodes.length} nodes · ${state.links.length} edges`;
}

export function createGraph(_ctx: ViewContext): HTMLElement {
  const element = document.createElement('section');
  element.id = 'pane-graph-view';
  element.dataset.view = 'graph';
  element.className = 'w-full h-full flex flex-col overflow-hidden graph-grid-bg';
  element.innerHTML = graphPaneMarkup;
  styleRoot = element;

  const stats = document.getElementById('graph-stats');
  if (stats) stats.textContent = `${state.nodes.length} nodes · ${state.links.length} edges`;

  const two = document.getElementById('btn-mode-2d')!;
  const three = document.getElementById('btn-mode-3d')!;
  const isolate = document.getElementById('btn-toggle-orphans')!;
  two.onclick = () => { setGraphMode('2d'); persistStyle({ mode: '2d' }); };
  three.onclick = () => { setGraphMode('3d'); persistStyle({ mode: '3d' }); };
  isolate.onclick = () => {
    state.isolateSelected = !state.isolateSelected;
    syncIsolateButton();
    persistStyle({ isolate: state.isolateSelected });
  };
  document.getElementById('btn-recenter')!.onclick = () => {
    if (state.graphMode === '2d') {
      resetFrameBudget();
      const width = (canvas?.width ?? 800) / dpr;
      const height = (canvas?.height ?? 480) / dpr;
      // Ease to the fitted view instead of snapping the camera.
      camTarget = starmapFitTarget(width, height);
      syncZoomReadout();
    } else {
      const width = (canvas?.width ?? 800) / dpr;
      const height = (canvas?.height ?? 480) / dpr;
      state.cam.rotX = CAMERA_DEFAULT.rotX;
      state.cam.rotY = CAMERA_DEFAULT.rotY;
      camTarget = fit3DTarget(width, height);
    }
    orbitFlying = false;
    orbitInertia.dx = 0;
    orbitInertia.dy = 0;
    clearDragState();
  };
  document.getElementById('btn-zoom-in')!.onclick = () => applyZoom(state.cam.zoom * 1.1);
  document.getElementById('btn-zoom-out')!.onclick = () => applyZoom(state.cam.zoom / 1.1);
  const stylePanel = element.querySelector<HTMLElement>('#graph-style-panel')!;
  document.getElementById('btn-graph-style')!.onclick = () => {
    stylePanel.classList.toggle('hidden');
    if (!stylePanel.classList.contains('hidden')) buildStylePanel();
  };
  element.querySelector<HTMLElement>('#btn-style-scope-reset')!.onclick = () => {
    const scope = element.querySelector<HTMLSelectElement>('#graph-style-scope');
    if (scope?.value) {
      clearGraphRepoOverride(scope.value);
    } else {
      setGraphStyleOverride(BASE_CONFIG.graph.defaults, null);
      setStarmapStyleOverride(BASE_CONFIG.graph.starmap.defaults, null);
    }
    syncStyle(true);
  };

  syncStyle();
  requestAnimationFrame(() => {
    canvas = element.querySelector<HTMLCanvasElement>('#graph-canvas');
    if (canvas) {
      resizeCanvas();
      fitCurrentView();
    }
  });
  if (!raf) raf = requestAnimationFrame(animationLoop);

  unsubscribeStats?.();
  unsubscribeStats = events.on('graph:refresh', () => {
    updateGraphStats();
    renderRepoChips();
  });
  unsubscribeLayout?.();
  unsubscribeLayout = events.on('graph:layout', () => {
    resetFrameBudget();
    resetStarmapRenderer();
    requestAnimationFrame(() => {
      resizeCanvas();
      fitCurrentView();
      updateGraphStats();
      updateClusterNote();
    });
  });
  unsubscribeStyle?.();
  unsubscribeStyle = events.on('graph:style:changed', () => syncStyle(true));
  unsubscribeRepo?.();
  unsubscribeRepo = events.on('repo:switch', () => {
    activePointers.clear();
    lastPinchDistance = 0;
    syncStyle(true);
    renderRepoChips();
  });

  const rel = (event: PointerEvent) => {
    const rect = canvas!.getBoundingClientRect();
    return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
  };
  const nearest = (point: { x: number; y: number }) => {
    let best = null as typeof state.nodes[number] | null;
    let bestDistance = 20;
    state.nodes.forEach(node => {
      const projected = project(node);
      const distance = Math.hypot(projected.x - point.x, projected.y - point.y);
      if (distance < bestDistance) { bestDistance = distance; best = node; }
    });
    return best;
  };
  const pinchDistance = () => {
    const points = [...activePointers.values()];
    return points.length < 2 ? 0 : Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
  };
  const endDrag = (event: PointerEvent) => {
    activePointers.delete(event.pointerId);
    if (activePointers.size < 2) lastPinchDistance = 0;
    // A released 3D orbit keeps modest momentum; a teleport-like synthetic
    // move (test harness, coarse pointer jump) does not fling the camera.
    const fling = Math.abs(orbitInertia.dx) < 40 && Math.abs(orbitInertia.dy) < 40 &&
      (Math.abs(orbitInertia.dx) > 1 || Math.abs(orbitInertia.dy) > 1);
    if (state.dragOrbit) {
      if (fling) {
        orbitFlying = true;
      } else {
        orbitFlying = false;
        orbitInertia.dx = 0;
        orbitInertia.dy = 0;
      }
    }
    if (pendingFly) {
      const distance = Math.hypot(event.clientX - pendingFly.x, event.clientY - pendingFly.y);
      const node = state.nodes.find(item => item.id === pendingFly!.id);
      pendingFly = null;
      if (node && distance < 5) flyToNode(node);
    }
    if (state.dragPointerId !== null && event.pointerId !== state.dragPointerId) return;
    clearDragState(event.pointerId);
    if (canvas && nearest(rel(event))) canvas.style.cursor = 'pointer';
  };

  const attach = () => {
    if (!canvas) return;
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (activePointers.size >= 2) {
        clearDragState();
        try { canvas!.releasePointerCapture(event.pointerId); } catch { /* not captured */ }
        lastPinchDistance = pinchDistance();
        return;
      }
      if (!event.isPrimary) return;
      if (state.dragPointerId !== null && state.dragPointerId !== event.pointerId) return;
      const point = rel(event);
      const node = nearest(point);
      if (node) {
        state.dragNode = node;
        state.dragOrbit = null;
        state.dragPointerId = event.pointerId;
        lastNodePoint = point;
        state.selectedNode = node.id;
        state.focusFile = node.label;
        state.focusPath = node.path || node.label;
        const focus = document.getElementById('opencode-focus-file');
        if (focus) focus.textContent = node.label;
        pendingFly = { id: node.id, x: event.clientX, y: event.clientY };
        events.emit('graph:select', state.focusPath);
      } else if (state.graphMode === '3d') {
        state.dragNode = null;
        state.dragOrbit = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        state.dragPointerId = event.pointerId;
        lastNodePoint = null;
        canvas!.style.cursor = 'grabbing';
      }
      try { canvas!.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
    });
    canvas.addEventListener('pointermove', event => {
      if (activePointers.has(event.pointerId)) {
        activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (activePointers.size >= 2) {
          const distance = pinchDistance();
          if (lastPinchDistance > 0 && distance > 0) applyZoom(state.cam.zoom * distance / lastPinchDistance);
          lastPinchDistance = distance;
          return;
        }
      }
      if (state.dragOrbit && state.dragOrbit.pointerId === event.pointerId) {
        if (!(event.buttons & 1)) { endDrag(event); return; }
        const dx = event.clientX - state.dragOrbit.x;
        const dy = event.clientY - state.dragOrbit.y;
        const orbit = orbitFromDelta(state.cam, dx, dy);
        state.cam.rotX = orbit.rotX;
        state.cam.rotY = orbit.rotY;
        if (Math.abs(dx) < 40 && Math.abs(dy) < 40) {
          orbitInertia.dx = dx;
          orbitInertia.dy = dy;
          orbitFlying = false;
        }
        state.dragOrbit.x = event.clientX;
        state.dragOrbit.y = event.clientY;
        return;
      }
      const point = rel(event);
      if (state.dragNode) {
        if (event.pointerId !== state.dragPointerId) return;
        if (!(event.buttons & 1)) { endDrag(event); return; }
        if (state.graphMode === '3d' && lastNodePoint) {
          const depth = project(state.dragNode).depth;
          const delta = cameraPlaneDelta(point.x - lastNodePoint.x, point.y - lastNodePoint.y, state.cam, depth);
          state.dragNode.x += delta.x;
          state.dragNode.y += delta.y;
          state.dragNode.z += delta.z;
        } else if (state.starmapLayout === 'rank') {
          state.dragNode.sx = (point.x - state.cam.x) / state.cam.zoom;
          state.dragNode.sy = (point.y - state.cam.y) / state.cam.zoom;
        } else {
          state.dragNode.x = (point.x - state.cam.x) / state.cam.zoom;
          state.dragNode.y = (point.y - state.cam.y) / state.cam.zoom;
        }
        lastNodePoint = point;
        state.dragNode.vx = 0; state.dragNode.vy = 0; state.dragNode.vz = 0;
        return;
      }
      if (state.dragPointerId !== null) return;
      const node = nearest(point);
      state.hoverNode = node;
      const info = document.getElementById('hud-hover-info');
      if (info) {
        info.classList.toggle('hidden', !node);
        if (node) info.textContent = `${node.label} · ${node.group}`;
      }
      if (canvas) canvas.style.cursor = node ? 'pointer' : 'grab';
    });
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('wheel', event => {
      event.preventDefault();
      applyZoom(state.cam.zoom * (event.deltaY > 0 ? 0.9 : 1.1));
    }, { passive: false });
  };
  requestAnimationFrame(attach);
  renderRepoChips();
  unsubscribeDaemon?.();
  unsubscribeDaemon = events.on('daemon:ready', () => renderRepoChips());

  return element;
}

export function disposeGraph(): void {
  unsubscribeStats?.();
  unsubscribeStats = null;
  unsubscribeLayout?.();
  unsubscribeLayout = null;
  unsubscribeStyle?.();
  unsubscribeStyle = null;
  unsubscribeRepo?.();
  unsubscribeRepo = null;
  unsubscribeDaemon?.();
  unsubscribeDaemon = null;
  styleRoot = null;
  activePointers.clear();
  lastPinchDistance = 0;
  clearDragState();
}
