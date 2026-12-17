import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildVisibleTree, cachedDirPaths, clearDirCache, getDirListing, setDirError, setDirListing, setExpandedPath,
} from '../src/data/repo-store.ts';

test('visible tree marks an expanded, unloaded folder as loading', () => {
  setDirListing('lazy-loading', '', {
    path: '', truncated: false,
    entries: [{ name: 'docs', type: 'folder', path: 'docs' }],
  });
  setExpandedPath('lazy-loading', 'docs', true);
  const tree = buildVisibleTree('lazy-loading');
  assert.equal(tree[0].type, 'folder');
  assert.equal(tree[0].expanded, true);
  assert.equal(tree[0].loading, true);
  assert.equal(tree[0].children, undefined);
});

test('visible tree nests a loaded level and carries symlink targets', () => {
  setDirListing('lazy-nested', '', {
    path: '', truncated: true,
    entries: [{ name: 'docs', type: 'folder', path: 'docs' }],
  });
  setExpandedPath('lazy-nested', 'docs', true);
  setDirListing('lazy-nested', 'docs', {
    path: 'docs', truncated: true,
    entries: [
      { name: 'a.md', type: 'file', path: 'docs/a.md' },
      { name: 'target', type: 'folder', path: 'docs/target', link: '../shared' },
    ],
  });
  const tree = buildVisibleTree('lazy-nested');
  assert.equal(tree[0].truncated, true);
  assert.equal(tree[0].loading, undefined);
  assert.equal(tree[0].children?.[0].path, 'docs/a.md');
  assert.equal(tree[0].children?.[1].link, '../shared');
  assert.deepEqual(cachedDirPaths('lazy-nested').sort(), ['', 'docs']);
});

test('an expanded folder that failed to load renders a retry marker', () => {
  setDirListing('lazy-error', '', {
    path: '', truncated: false,
    entries: [{ name: 'docs', type: 'folder', path: 'docs' }],
  });
  setExpandedPath('lazy-error', 'docs', true);
  setDirError('lazy-error', 'docs');
  const tree = buildVisibleTree('lazy-error');
  assert.equal(tree[0].error, true);
  assert.equal(tree[0].loading, false);
});

test('clearDirCache drops only one repo and a later load replaces the level', () => {
  setDirListing('lazy-one', '', { path: '', truncated: false, entries: [{ name: 'a.md', type: 'file', path: 'a.md' }] });
  setDirListing('lazy-two', '', { path: '', truncated: false, entries: [{ name: 'b.md', type: 'file', path: 'b.md' }] });
  clearDirCache('lazy-one');
  assert.equal(getDirListing('lazy-one', ''), null);
  assert.ok(getDirListing('lazy-two', ''));
  setDirListing('lazy-one', '', { path: '', truncated: false, entries: [{ name: 'c.md', type: 'file', path: 'c.md' }] });
  assert.equal(buildVisibleTree('lazy-one')[0].name, 'c.md');
});
