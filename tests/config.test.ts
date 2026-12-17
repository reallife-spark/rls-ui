import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeConfig } from '../src/config.ts';
import { BASE_CONFIG } from '../src/persistence.ts';
import { setSplitRatio, walkViewNames } from '../src/workspace.ts';
import type { ViewNode } from '../src/types.ts';

const base = {
  active: 'cockpit',
  workspaces: {
    cockpit: { main: { id: 'root', type: 'split', direction: 'horizontal', ratio: [0.18, 0.5, 0.32], children: [] } },
  },
  theme: { accent: '#58a6ff', bg: '#0d1117', purple: '#bc8cff' },
  snippets: { base: '/* base */' },
};

test('mergeConfig keeps base theme tokens that the override does not mention', () => {
  const result = mergeConfig(base, { theme: { accent: '#ff0000' } });
  assert.equal(result.theme.accent, '#ff0000');
  assert.equal(result.theme.bg, '#0d1117');
  assert.equal(result.theme.purple, '#bc8cff');
});

test('office config deep-merges over the checked-in baseline', () => {
  assert.equal(BASE_CONFIG.office.document, 'welcome.docx');
  const result = mergeConfig(BASE_CONFIG, { office: { editorBaseUrl: 'http://editor' } });
  assert.equal(result.office.editorBaseUrl, 'http://editor');
  assert.equal(result.office.wopiBaseUrl, './wopi');
  assert.equal(result.office.manifestUrl, './wopi/manifest.json');
  assert.equal(result.office.document, 'welcome.docx');
});

test('daemon config deep-merges over the checked-in baseline', () => {
  assert.equal(BASE_CONFIG.daemon.enabled, true);
  assert.equal(BASE_CONFIG.daemon.baseUrl, 'http://127.0.0.1:8787');
  const result = mergeConfig(BASE_CONFIG, { daemon: { baseUrl: 'http://daemon:8787' } });
  assert.equal(result.daemon.baseUrl, 'http://daemon:8787');
  assert.equal(result.daemon.enabled, true);
});

test('mergeConfig replaces arrays wholesale and keeps the active workspace from an override', () => {
  const result = mergeConfig(base, {
    active: 'studio',
    workspaces: { cockpit: { main: { id: 'root', type: 'split', direction: 'horizontal', ratio: [0.2, 0.5, 0.3], children: [] } } },
  });
  assert.equal(result.active, 'studio');
  assert.deepEqual(result.workspaces.cockpit.main.ratio, [0.2, 0.5, 0.3]);
});

const limits: Array<[number, number]> = [[0.1, 0.35], [0.25, 1], [0.18, 0.55]];

test('setSplitRatio clamps an over-dragged left pane to its configured maximum', () => {
  const next = setSplitRatio([0.18, 0.5, 0.32], 0, 0.7, limits);
  assert.ok(Math.abs(next[0] - 0.35) < 1e-9, `left was ${next[0]}`);
  assert.ok(Math.abs(next.reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test('setSplitRatio preserves the other panes minimum widths when the center is dragged wide', () => {
  const next = setSplitRatio([0.18, 0.5, 0.32], 1, 0.95, limits);
  assert.ok(next[0] >= 0.1 - 1e-9, `left was ${next[0]}`);
  assert.ok(next[2] >= 0.18 - 1e-9, `right was ${next[2]}`);
  assert.ok(Math.abs(next.reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test('walkViewNames finds every leaf view in a nested workspace tree', () => {
  const tree = {
    id: 'root', type: 'split', direction: 'horizontal', ratio: [0.18, 0.5, 0.32], children: [
      { id: 'l', type: 'tabs', currentTab: 0, children: [{ id: 'lf', type: 'leaf', view: 'file-explorer' }] },
      { id: 'c', type: 'split', direction: 'vertical', ratio: [0.75, 0.25], children: [
        { id: 'g', type: 'leaf', view: 'graph' },
        { id: 't', type: 'leaf', view: 'terminal' },
      ] },
      { id: 'r', type: 'tabs', currentTab: 0, children: [{ id: 'oc', type: 'leaf', view: 'opencode' }] },
    ],
  } as unknown as ViewNode;
  assert.deepEqual(walkViewNames(tree).sort(), ['file-explorer', 'graph', 'opencode', 'terminal']);
});
