import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  centerHeaderMarkup,
  fileExplorerMarkup,
  graphPaneMarkup,
  headerMarkup,
  officeMarkup,
  openCodeMarkup,
  overlayMarkup,
  studioMarkup,
  terminalPaneMarkup,
} from '../src/views/markup.ts';

const source = readFileSync(new URL('../src/views/markup.ts', import.meta.url), 'utf8');
const cssSource = readFileSync(new URL('../src/styles/main.css', import.meta.url), 'utf8');
const shellSource = readFileSync(new URL('../src/shell.ts', import.meta.url), 'utf8');
const allMarkup = [
  headerMarkup, overlayMarkup, centerHeaderMarkup, fileExplorerMarkup, graphPaneMarkup,
  terminalPaneMarkup, studioMarkup, officeMarkup, openCodeMarkup,
].join('\n');

const paneHeaders: Array<[string, string]> = [
  ['file explorer', fileExplorerMarkup],
  ['center', centerHeaderMarkup],
  ['terminal', terminalPaneMarkup],
  ['studio', studioMarkup],
  ['office', officeMarkup],
  ['opencode', openCodeMarkup],
];

test('markup has no invalid py-0.2 utility', () => {
  assert.ok(!source.includes('py-0.2'), 'py-0.2 is not a Tailwind class and removes badge padding');
});

test('every pane header uses the shared pane-header class', () => {
  for (const [name, markup] of paneHeaders) {
    assert.ok(markup.includes('pane-header'), `${name} header is missing pane-header`);
  }
});

test('exported markup has no duplicate element ids', () => {
  const ids = [...allMarkup.matchAll(/id="([^"]+)"/g)].map(match => match[1]);
  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  assert.deepEqual(duplicates, [], 'duplicate ids break getElementById and event wiring');
});

test('pane widths stay relative to the configured split', () => {
  for (const width of ['min-w-[120px]', 'min-w-[200px]', 'min-w-[240px]']) {
    assert.ok(!source.includes(width), `${width} floors the pane and causes overflow in small containers`);
  }
});

test('center mode switcher is a tablist', () => {
  assert.ok(centerHeaderMarkup.includes('role="tablist"'), 'mode switcher needs a tablist role');
  assert.ok(centerHeaderMarkup.includes('role="tab"'), 'mode buttons need tab roles');
});

test('center header has one header bar, not a nested duplicate', () => {
  assert.ok(!centerHeaderMarkup.includes('class="h-8 bg-gh-panel border-b'),
    'the old prototype header bar is still nested inside pane-header');
});

test('stylesheet declares a size container and container queries', () => {
  assert.ok(cssSource.includes('container-type: inline-size'), 'workspace-container is not a size container');
  assert.ok(cssSource.includes('@container'), 'no container queries to adapt narrow embedded views');
});

test('settings trigger has menu semantics and keyboard close', () => {
  assert.ok(shellSource.includes('aria-haspopup'), 'settings trigger is missing aria-haspopup');
  assert.ok(shellSource.includes('aria-expanded'), 'settings trigger is missing aria-expanded');
  assert.ok(shellSource.includes('Escape'), 'settings panel cannot be closed with Escape');
});

test('mode tabs support arrow-key navigation', () => {
  assert.ok(shellSource.includes('ArrowLeft') && shellSource.includes('ArrowRight'),
    'mode switcher does not handle arrow keys');
});
