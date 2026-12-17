import { currentConfig } from '../persistence.ts';
import type { GraphStyle, StarmapStyle } from '../types.ts';

// The starmap camera fit needs the wider 0.15 lower bound at 300 nodes; the
// explicit controls and wheel share the same bounds so the readout cannot drift.
export const ZOOM_MIN = 0.15;
export const ZOOM_MAX = 4;
export const STARMAP_DENSITY_MIN = 0.4;
export const STARMAP_DENSITY_MAX = 1.6;
export const CAMERA_DEFAULT = { x: 0, y: 0, zoom: 1, rotX: 0.35, rotY: 0.45 };

/**
 * Graph colours are token names, not hex. Each role has a bounded palette so
 * the canvas cannot drift from the shared gh-* theme or the mobile parity test.
 */
export const TOKEN_CHOICES: Record<string, string[]> = {
  nodeColor: ['accent', 'purple', 'muted'],
  selectedColor: ['accent', 'purple', 'muted'],
  mutedColor: ['accent', 'purple', 'muted'],
  edgeColor: ['muted', 'coral'],
  edgeHighlight: ['muted', 'coral'],
  labelColor: ['text'],
  background: ['bg'],
  nodeFill: ['elevated'],
  border: ['border'],
};

/** Global defaults with an optional per-repo override layer. */
export function resolveGraphStyle(repo: string): GraphStyle {
  const graph = currentConfig().graph;
  return { ...graph.defaults, ...(graph.repos[repo] || {}) };
}

/** Star-map defaults with an optional per-repo override layer. */
export function resolveStarmapStyle(repo: string): StarmapStyle {
  const starmap = currentConfig().graph.starmap;
  return { ...starmap.defaults, ...(starmap.repos[repo] || {}) };
}

export function clampStarmapDensity(value: number): number {
  return Math.min(STARMAP_DENSITY_MAX, Math.max(STARMAP_DENSITY_MIN, value));
}

export function tokenColor(name: string, theme: Record<string, string>): string {
  return theme[name] || theme.muted || '#8b949e';
}

export function withAlpha(hex: string, alpha: number): string {
  const raw = hex.replace('#', '');
  const normalized = raw.length === 3 ? raw.split('').map(c => c + c).join('') : raw;
  const value = parseInt(normalized, 16);
  if (!Number.isFinite(value) || normalized.length !== 6) return `rgba(139,148,158,${alpha})`;
  return `rgba(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255},${alpha})`;
}

export function clampZoom(value: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
}

export function formatZoom(value: number): string {
  return `${Math.round(value * 100)}%`;
}
