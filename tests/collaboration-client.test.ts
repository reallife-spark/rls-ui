import assert from 'node:assert/strict';
import test from 'node:test';

import { createCollaborationClient } from '../src/data/collaboration-client.ts';
import type { DaemonClient } from '../src/data/daemon.ts';
import type { CollaborationConfig, DaemonConfig } from '../src/types.ts';

const daemon = (capabilities: string[]): DaemonClient => ({
  status: () => ({ available: true, version: '1', capabilities }),
  async probe() { return this.status(); },
});

const config = (enabled: boolean, baseUrl = 'http://127.0.0.1:8787'): DaemonConfig => ({ enabled, baseUrl });

const collaboration = (): CollaborationConfig => ({
  enabled: true,
  human: { seatId: 'human', displayName: 'Ada' },
  ai: { seatId: 'assistant', label: 'OpenCode Assistant' },
  activity: { path: '', limit: 200 },
  ui: { activityLimit: 50, aiLabel: 'OpenCode Assistant', showMePhrase: 'show me' },
});

test('collaboration client makes no request when the daemon or capability is absent', async () => {
  let calls = 0;
  const doFetch = (async () => { calls++; return new Response('{}'); }) as typeof fetch;
  for (const client of [
    createCollaborationClient(config(false), daemon(['collaboration']), { fetch: doFetch }),
    createCollaborationClient(config(true, ''), daemon(['collaboration']), { fetch: doFetch }),
    createCollaborationClient(config(true), daemon(['files']), { fetch: doFetch }),
  ]) {
    assert.equal(client.status().available, false);
    assert.deepEqual(await client.seats('welcome.docx'), []);
    assert.deepEqual(await client.activity(), []);
  }
  assert.equal(calls, 0);
});

test('collaboration client reads seats with per-seat tokens from the daemon', async () => {
  const urls: string[] = [];
  const payload = {
    document: 'welcome.docx',
    seats: [
      { kind: 'human', id: 'human', displayName: 'Ada', target: 'welcome.docx', token: 'rls.human.abc.QWRh' },
      { kind: 'ai', id: 'assistant', displayName: 'OpenCode Assistant', session: 's-1', target: 'welcome.docx', token: 'rls.assistant.abc.T3Blbg' },
    ],
  };
  const doFetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as typeof fetch;
  const client = createCollaborationClient(config(true), daemon(['collaboration']), { fetch: doFetch });
  assert.equal(client.status().available, true);
  const seats = await client.seats('welcome.docx', 's-1');
  assert.equal(seats.length, 2);
  assert.equal(seats[0].token, 'rls.human.abc.QWRh');
  assert.equal(seats[1].session, 's-1');
  assert.equal(urls[0], 'http://127.0.0.1:8787/api/collaboration/seats?document=welcome.docx&session=s-1');
});

test('collaboration client returns a bounded newest-first activity view', async () => {
  const doFetch = (async () => new Response(JSON.stringify({
    activity: [
      { id: '2', timestamp: '2026-11-25T10:00:02Z', actor: { kind: 'ai', id: 'assistant', displayName: 'Assistant' }, channel: 'visual', target: { kind: 'document', id: 'a.docx' }, action: 'append', beforeHash: null, afterHash: 'def' },
      { id: '1', timestamp: '2026-11-25T10:00:01Z', actor: { kind: 'human', id: 'human', displayName: 'Ada' }, channel: 'wopi', target: { kind: 'document', id: 'a.docx' }, action: 'edit', beforeHash: 'abc', afterHash: null },
    ],
  }))) as typeof fetch;
  const client = createCollaborationClient(config(true), daemon(['collaboration']), { fetch: doFetch });
  const activity = await client.activity(2);
  assert.equal(activity.length, 2);
  assert.equal(activity[0].channel, 'visual');
  assert.equal(activity[1].actor.kind, 'human');
  assert.equal(await client.activity(1).then(items => items.length), 2);
});

test('collaboration client treats a failed probe as offline without throwing', async () => {
  const doFetch = (async () => { throw new Error('offline'); }) as typeof fetch;
  const client = createCollaborationClient(config(true), daemon(['collaboration']), { fetch: doFetch });
  assert.deepEqual(await client.seats('welcome.docx'), []);
  assert.deepEqual(await client.activity(), []);
});

test('collaboration config keeps the show-me phrase and activity bound', () => {
  const cfg = collaboration();
  assert.equal(cfg.ui.showMePhrase, 'show me');
  assert.equal(cfg.ui.activityLimit, 50);
});
