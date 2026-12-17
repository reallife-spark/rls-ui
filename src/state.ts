export interface GraphNode {
  id: number;
  label: string;        // basename shown in the UI
  path?: string;        // repo-relative identity from F02 onwards
  group: string;
  color: string;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  sx?: number; sy?: number; // deterministic star-map layout, separate from 3D physics
  rank?: number;            // longest-path depth from directed edges
  degree?: number;          // undirected degree, drives the star radius
}

export interface GraphLink { source: number; target: number }

export interface Camera {
  x: number; y: number; zoom: number; rotX: number; rotY: number;
}

export interface DragOrbit {
  pointerId: number;
  x: number;   // last client X
  y: number;   // last client Y
}

export interface AppState {
  repo: string;
  cwd: string;
  focusFile: string | null;  // basename shown in the UI
  focusPath: string | null;  // repo-relative identity, shared with the graph
  selectedNode: number | null;
  isolateSelected: boolean;
  graphMode: '2d' | '3d';
  starmapPalette: 'wayfinder' | 'token';
  starmapLabels: boolean;
  starmapFlow: boolean;
  starmapMotion: boolean;
  starmapDensity: number;
  starmapLayout: 'rank' | 'physics';
  starmapFallback: boolean;
  prefersReducedMotion: boolean;
  cam: Camera;
  nodes: GraphNode[];
  links: GraphLink[];
  hoverNode: GraphNode | null;
  dragNode: GraphNode | null;
  dragOrbit: DragOrbit | null;
  dragPointerId: number | null;  // owner of the active node/orbit drag
  pendingDocDiff: string | null;
  uiTheme: 'compact' | 'cyber';
  uiCardCount: number;
}

export const state: AppState = {
  repo: 'home',
  cwd: '~/home',
  focusFile: null,
  focusPath: null,
  selectedNode: null,
  isolateSelected: false,
  graphMode: '2d',
  // The star-map is the default 2D renderer; reduced-motion users start still.
  starmapPalette: 'wayfinder',
  starmapLabels: true,
  starmapFlow: true,
  starmapMotion: typeof window === 'undefined' || !window.matchMedia
    ? true
    : !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  starmapDensity: 1,
  starmapLayout: 'rank',
  starmapFallback: false,
  prefersReducedMotion: typeof window !== 'undefined' && !!window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  cam: { x: 0, y: 0, zoom: 1, rotX: 0.35, rotY: 0.45 },
  nodes: [],
  links: [],
  hoverNode: null,
  dragNode: null,
  dragOrbit: null,
  dragPointerId: null,
  pendingDocDiff: null,
  uiTheme: 'compact',
  uiCardCount: 1,
};

type Handler = (payload?: unknown) => void;
const handlers = new Map<string, Set<Handler>>();

export const events = {
  emit(event: string, payload?: unknown) {
    handlers.get(event)?.forEach(handler => handler(payload));
  },
  on(event: string, handler: Handler) {
    if (!handlers.has(event)) handlers.set(event, new Set());
    handlers.get(event)!.add(handler);
    return () => handlers.get(event)?.delete(handler);
  },
};

if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', event => {
    state.prefersReducedMotion = event.matches;
    events.emit('graph:style:changed');
  });
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char] as string);
}

export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}
