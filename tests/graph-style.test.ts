import assert from 'node:assert/strict';
import test from 'node:test';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  },
});

const {
  CAMERA_DEFAULT, STARMAP_DENSITY_MAX, STARMAP_DENSITY_MIN, TOKEN_CHOICES, clampStarmapDensity,
  clampZoom, formatZoom, resolveGraphStyle, resolveStarmapStyle, tokenColor, withAlpha,
} = await import('../src/data/graph-style.ts');
const {
  BASE_CONFIG, clearGraphRepoOverride, setGraphStyleOverride, setStarmapStyleOverride,
} = await import('../src/persistence.ts');

test('graph defaults reproduce the existing presentation and use token names', () => {
  const defaults = BASE_CONFIG.graph.defaults;
  assert.equal(defaults.mode, '2d');
  assert.equal(defaults.isolate, false);
  assert.equal(defaults.nodeSize, 5);
  assert.equal(defaults.edgeWidth, 1.3);
  assert.equal(defaults.labels, true);
  assert.equal(defaults.labelSize, 10);
  assert.equal(CAMERA_DEFAULT.zoom, 1);
  assert.equal(CAMERA_DEFAULT.rotX, 0.35);
  assert.equal(CAMERA_DEFAULT.rotY, 0.45);
});

test('styler colours map only to the agreed named tokens', () => {
  const defaults = BASE_CONFIG.graph.defaults;
  assert.equal(defaults.nodeColor, 'accent');
  assert.equal(defaults.selectedColor, 'purple');
  assert.equal(defaults.mutedColor, 'muted');
  assert.equal(defaults.edgeColor, 'muted');
  assert.equal(defaults.edgeHighlight, 'coral');
  assert.equal(defaults.labelColor, 'text');
  assert.equal(defaults.background, 'bg');
  assert.equal(defaults.nodeFill, 'elevated');
  assert.equal(defaults.border, 'border');
  assert.deepEqual(TOKEN_CHOICES.nodeColor, ['accent', 'purple', 'muted']);
  assert.deepEqual(TOKEN_CHOICES.edgeColor, ['muted', 'coral']);
  assert.deepEqual(TOKEN_CHOICES.labelColor, ['text']);
  for (const key of Object.keys(TOKEN_CHOICES)) {
    assert.ok(TOKEN_CHOICES[key].includes(String(defaults[key as keyof typeof defaults])), `${key} default is in its bounded palette`);
  }
});

test('zoom is clamped to the starmap 0.15–4 bounds and formatted as a percentage', () => {
  assert.equal(clampZoom(0.1), 0.15);
  assert.equal(clampZoom(9), 4);
  assert.equal(clampZoom(1.25), 1.25);
  assert.equal(formatZoom(1), '100%');
  assert.equal(formatZoom(0.3), '30%');
});

test('star-map defaults and density stay inside the accepted bounds', () => {
  const starmap = BASE_CONFIG.graph.starmap.defaults;
  assert.equal(starmap.palette, 'wayfinder');
  assert.equal(starmap.layout, 'rank');
  assert.equal(starmap.motion, true);
  assert.equal(starmap.labels, true);
  assert.equal(starmap.flow, true);
  assert.equal(starmap.density, 1);
  assert.equal(clampStarmapDensity(0.1), STARMAP_DENSITY_MIN);
  assert.equal(clampStarmapDensity(9), STARMAP_DENSITY_MAX);
  assert.equal(clampStarmapDensity(1.2), 1.2);
});

test('star-map global defaults and per-repo overrides stay in the config seam', () => {
  store.clear();
  setStarmapStyleOverride({ palette: 'token', density: 0.7 });
  setStarmapStyleOverride({ layout: 'physics' }, 'home');
  assert.equal(resolveStarmapStyle('home').palette, 'token');
  assert.equal(resolveStarmapStyle('home').density, 0.7);
  assert.equal(resolveStarmapStyle('home').layout, 'physics');
  assert.equal(resolveStarmapStyle('sparknet').layout, 'rank');
  clearGraphRepoOverride('home');
  assert.equal(resolveStarmapStyle('home').layout, 'rank');
  assert.equal(resolveStarmapStyle('home').palette, 'token');
  setGraphStyleOverride({ edgeWidth: 2 });
  assert.equal(resolveGraphStyle('home').edgeWidth, 2);
  setStarmapStyleOverride(BASE_CONFIG.graph.starmap.defaults, null);
  assert.equal(resolveStarmapStyle('home').density, 1);
  assert.equal(resolveGraphStyle('home').edgeWidth, 2);
  store.clear();
});

test('colours resolve through the shared token surface, with hex alpha for canvas', () => {
  const theme = { muted: '#8b949e', accent: '#58a6ff', purple: '#bc8cff' };
  assert.equal(tokenColor('accent', theme), '#58a6ff');
  assert.equal(tokenColor('missing', theme), '#8b949e');
  assert.equal(withAlpha('#58a6ff', 0.5), 'rgba(88,166,255,0.5)');
  assert.equal(withAlpha('#abc', 1), 'rgba(170,187,204,1)');
});

test('global defaults and per-repo overrides stay in the config seam', () => {
  store.clear();
  setGraphStyleOverride({ edgeWidth: 2 });
  setGraphStyleOverride({ nodeColor: 'purple' }, 'home');
  assert.equal(resolveGraphStyle('home').edgeWidth, 2);
  assert.equal(resolveGraphStyle('home').nodeColor, 'purple');
  assert.equal(resolveGraphStyle('sparknet').nodeColor, 'accent');
  clearGraphRepoOverride('home');
  assert.equal(resolveGraphStyle('home').nodeColor, 'accent');
  store.clear();
});
