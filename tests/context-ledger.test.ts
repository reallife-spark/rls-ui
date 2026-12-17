import assert from 'node:assert/strict';
import test from 'node:test';

import {
  absoluteAddress, basename, contextSnapshot, dedupeByAddress, entriesFromMessages, folderPathsFor,
  normalizeContextPath, parentPath, withAbsolutePaths,
} from '../src/data/context-ledger.ts';
import { deriveContextEntries, entriesFromToolParts, inferredPrecontextPaths, pickSession, repoForDirectory, toRepoRelativePath } from '../src/data/context-source.ts';
import { createExactTokenCounter, parseTokenizeResponse } from '../src/data/context-tokenize.ts';
import type { OpenCodeMessage } from '../src/data/opencode-client.ts';

function message(id: string, parts: OpenCodeMessage['parts'], extra: Partial<OpenCodeMessage> = {}): OpenCodeMessage {
  return { id, role: 'assistant', createdAt: 1700000000000, parts, ...extra };
}

test('context paths normalize, split into folders and keep absolutes', () => {
  assert.equal(normalizeContextPath('/a//b/../c'), '/a/c');
  assert.equal(normalizeContextPath('data:text/plain,x'), 'data:text/plain,x');
  assert.equal(basename('/a/b/c.md'), 'c.md');
  assert.equal(parentPath('/a/b/c.md'), '/a/b');
  assert.deepEqual(folderPathsFor('/a/b/c.md'), ['/a', '/a/b']);
  assert.deepEqual(withAbsolutePaths([{
    id: 'x', kind: 'file', name: 'c.md', path: 'docs/c.md', parentPath: 'docs', source: 'tool',
    confidence: 'observed', status: 'active', tokenBasis: 'unavailable',
  }], '/root')[0].absolutePath, '/root/docs/c.md');
});

test('a prompt file part becomes an observed entry and dedupes by address', () => {
  const messages = [message('m1', [{
    type: 'file', mime: 'text/markdown', url: 'data:text/markdown,# hi', filename: 'docs/a.md',
  }])];
  const entries = entriesFromMessages(messages, 's1');
  const file = entries.find(entry => entry.kind === 'file');
  assert.equal(file?.path, 'docs/a.md');
  assert.equal(file?.source, 'prompt');
  assert.equal(file?.confidence, 'observed');
  assert.equal(file?.sessionId, 's1');
  const deduped = dedupeByAddress(withAbsolutePaths(entries, '/root'));
  assert.equal(deduped.filter(entry => entry.kind === 'file').length, 1);
  assert.equal(absoluteAddress(deduped.find(entry => entry.kind === 'file')!), '/root/docs/a.md');
});

test('tool parts contribute observed paths from input, output and title', () => {
  const messages = [message('m1', [
    { type: 'tool', tool: 'read', input: { path: 'src/a.ts' }, output: 'ok' },
    { type: 'tool', tool: 'edit', title: 'wrote docs/report.md' },
  ])];
  const entries = entriesFromToolParts(messages, 's1').filter(entry => entry.kind === 'file');
  const paths = entries.map(entry => entry.path).sort();
  assert.deepEqual(paths, ['docs/report.md', 'src/a.ts']);
  assert.ok(entries.every(entry => entry.source === 'tool' && entry.confidence === 'observed'));
});

test('derived context merges prompt, tool and inferred workspace files', () => {
  const messages = [message('m1', [
    { type: 'tool', tool: 'read', input: { path: 'src/a.ts' } },
    { type: 'file', mime: 'text/plain', filename: 'note.txt', url: 'data:text/plain,x' },
  ])];
  const entries = deriveContextEntries({
    sessionId: 's1', directory: '/root', messages, repoRoot: '/root', now: 5,
  });
  const files = entries.filter(entry => entry.kind === 'file');
  assert.ok(files.some(entry => entry.path === 'src/a.ts' && entry.source === 'tool'));
  assert.ok(files.some(entry => entry.path === 'note.txt' && entry.source === 'prompt'));
  assert.ok(files.some(entry => entry.absolutePath === '/root/AGENTS.md' && entry.source === 'instruction'));
  assert.equal(files.filter(entry => absoluteAddress(entry) === '/root/AGENTS.md' && entry.source === 'instruction').length, 1);
  const snapshot = contextSnapshot('s1', entries);
  assert.ok(snapshot.totals.files >= 3);
  assert.ok(snapshot.totals.folders >= 1);
});

test('precontext includes the workspace spine and absolute variants', () => {
  const paths = inferredPrecontextPaths('/root');
  assert.ok(paths.includes('AGENTS.md'));
  assert.ok(paths.includes('/root/05_Knowledge/MEMORY.md'));
});

test('repo resolution prefers the longest matching root', () => {
  const repos = [
    { id: 'home', label: 'Home', cwd: '/mnt/home', root: '/mnt/home' },
    { id: 'nested', label: 'Nested', cwd: '/mnt/home/sub', root: '/mnt/home/sub' },
  ];
  assert.equal(repoForDirectory('/mnt/home/sub/x', repos)?.id, 'nested');
  assert.equal(toRepoRelativePath('/mnt/home/sub/x', repos[1]), 'x');
  assert.equal(toRepoRelativePath('/elsewhere/x', repos[1]), null);
});

test('tokenizer response parsing and exact counts apply to an entry', async () => {
  assert.deepEqual(parseTokenizeResponse({ ok: true, tokens: 12.7, tokenizer: 'qwen3-coder', model: 'm', chars: 40 }), {
    ok: true, tokens: 12, tokenizer: 'qwen3-coder', model: 'm', bytes: undefined, chars: 40,
  });
  assert.equal(parseTokenizeResponse({ ok: false, error: 'unsupported model' }).ok, false);
  const counter = createExactTokenCounter({
    daemonUrl: 'http://127.0.0.1:8787',
    canTokenize: () => true,
    model: () => 'provider/model',
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, tokens: 7, tokenizer: 'qwen3-coder', model: 'provider/model' }) }),
  });
  const result = await counter.count({
    id: 'x', kind: 'file', name: 'a.md', path: 'a.md', parentPath: '', source: 'tool',
    confidence: 'observed', status: 'active', tokenBasis: 'unavailable',
  }, 'hello world');
  assert.equal(result.result.ok, true);
  assert.equal(result.entry.tokenBasis, 'exact');
  assert.equal(result.entry.tokens, 7);
});

test('pickSession prefers an explicit selection, then the scoped directory, then the newest', () => {
  const sessions = [
    { id: 'newest', title: 'Newest', directory: '/repo/other', updatedAt: 30 },
    { id: 'scoped', title: 'Scoped', directory: '/repo/home', updatedAt: 20 },
    { id: 'old', title: 'Old', directory: '/repo/home', updatedAt: 10 },
  ];
  assert.equal(pickSession(sessions, 'old', '/repo/home')?.id, 'old');
  assert.equal(pickSession(sessions, null, '/repo/home/sub')?.id, 'scoped');
  assert.equal(pickSession(sessions, 'missing', '/nowhere')?.id, 'newest');
  assert.equal(pickSession([], 'any', '/repo'), null);
});
