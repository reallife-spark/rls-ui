import assert from 'node:assert/strict';
import test from 'node:test';
import { GITEA_URL, resolveGiteaTarget } from '../src/data/gitea.ts';

test('same-origin deployed app embeds the public Gitea URL', () => {
  assert.deepEqual(resolveGiteaTarget(GITEA_URL, 'https://real-life.dev'),
    { kind: 'frame', url: 'https://real-life.dev/gitea/' });
});

test('root-relative /gitea/ resolves under the deployed origin', () => {
  assert.deepEqual(resolveGiteaTarget('/gitea/', 'https://real-life.dev'),
    { kind: 'frame', url: 'https://real-life.dev/gitea/' });
});

test('local dev origin falls back instead of framing a cross-origin URL', () => {
  assert.deepEqual(resolveGiteaTarget(GITEA_URL, 'http://127.0.0.1:4173'),
    { kind: 'fallback', url: GITEA_URL });
});

test('cross-origin and non-http targets are refused', () => {
  for (const raw of ['//evil.example/gitea/', 'javascript:alert(1)']) {
    assert.deepEqual(resolveGiteaTarget(raw, 'https://real-life.dev'),
      { kind: 'fallback', url: GITEA_URL }, raw);
  }
});

test('missing state lands on the Gitea sign-in screen', () => {
  assert.deepEqual(resolveGiteaTarget(undefined, 'https://real-life.dev'),
    { kind: 'frame', url: `${GITEA_URL}user/login` });
});

test('a stale dashboard bookmark is redirected to sign-in', () => {
  assert.deepEqual(resolveGiteaTarget('/gitea/dashboard', 'https://real-life.dev'),
    { kind: 'frame', url: `${GITEA_URL}user/login` });
});
