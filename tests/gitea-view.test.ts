import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const config = JSON.parse(read('../config/workspaces.json'));

test('gitea workspace uses the three-pane layout with shared leaves', () => {
  const gitea = config.workspaces.gitea;
  assert.ok(gitea, 'gitea workspace missing');
  assert.deepEqual(gitea.main.ratio, [0.18, 0.5, 0.32]);
  const leaves = JSON.stringify(gitea.main.children);
  assert.match(leaves, /"view":"file-explorer","shared":true/);
  assert.match(leaves, /"view":"gitea"/);
  assert.match(leaves, /"view":"opencode","shared":true/);
});

test('gitea view is registered through the registry', () => {
  assert.match(read('../src/views/registry.ts'), /gitea: fromFactory\('gitea', createGitea\)/);
  assert.match(read('../src/types.ts'), /'gitea'/);
});

test('mode switcher and shell expose gitea', () => {
  const markup = read('../src/views/markup.ts');
  assert.match(markup, /id="mode-btn-gitea" data-workspace="gitea"/);
  assert.match(markup, /id="controls-gitea"/);
  assert.match(read('../src/shell.ts'), /'graph', 'studio', 'vm', 'desktop', 'gitea'/);
});
