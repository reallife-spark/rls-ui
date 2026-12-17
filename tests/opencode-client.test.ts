import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createLiveOpenCodeProvider,
  createOpenCodeProvider,
  createSimulatedOpenCodeProvider,
  OpenCodeStreamAssembler,
  setOpenCodeProvider,
  subscribeOpenCode,
  type OpenCodeEvent,
  resolveUiUrl,
} from '../src/data/opencode-client.ts';
import type { DaemonStatus } from '../src/data/daemon.ts';

const liveStatus: DaemonStatus = { available: true, version: '0.1.0', capabilities: ['files', 'graph', 'opencode'] };
const unavailable: DaemonStatus = { available: false, version: '', capabilities: [] };

function fakeFetch(responses: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const doFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init || {} });
    const next = responses.shift();
    return {
      ok: (next?.status ?? 200) < 400,
      status: next?.status ?? 200,
      json: async () => next?.body ?? {},
    } as Response;
  };
  return { doFetch: doFetch as typeof fetch, calls };
}

test('simulated provider never claims a live session', async () => {
  const provider = createSimulatedOpenCodeProvider();
  assert.equal(provider.live, false);
  assert.equal(await provider.ensureSession('/repo'), null);
  assert.deepEqual(provider.status(), { live: false, sessionID: null, lastDecision: null });
});

test('provider selection requires daemon, capability and base URL', () => {
  const daemon = (status: DaemonStatus) => ({ status: () => status, probe: async () => status });
  assert.equal(createOpenCodeProvider({ baseUrl: 'http://127.0.0.1:8787', enabled: true }, daemon(unavailable)).live, false);
  assert.equal(createOpenCodeProvider({ baseUrl: '', enabled: true }, daemon(liveStatus)).live, false);
  assert.equal(createOpenCodeProvider({ baseUrl: 'http://127.0.0.1:8787', enabled: true },
    daemon({ ...liveStatus, capabilities: ['files'] })).live, false);
  assert.equal(createOpenCodeProvider({ baseUrl: 'http://127.0.0.1:8787', enabled: true }, daemon(liveStatus)).live, true);
});

test('live provider creates a cwd-scoped session, prompts and replies', async () => {
  const { doFetch, calls } = fakeFetch([
    { body: { data: { id: 's-1' } } },
    { body: { data: {} } },
    { status: 204, body: null },
  ]);
  const provider = createLiveOpenCodeProvider('http://127.0.0.1:8787/', { fetch: doFetch });
  assert.equal(await provider.ensureSession('/tmp/repo'), 's-1');
  await provider.prompt('s-1', 'review this');
  assert.equal(await provider.replyPermission('s-1', 'p-1', 'once'), true);
  assert.deepEqual(calls.map(call => call.url), [
    'http://127.0.0.1:8787/opencode/api/session',
    'http://127.0.0.1:8787/opencode/api/session/s-1/prompt',
    'http://127.0.0.1:8787/opencode/api/session/s-1/permission/p-1/reply',
  ]);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { title: 'rls-ui', location: { directory: '/tmp/repo' } });
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { text: 'review this', files: [] });
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), { decision: 'once' });
  assert.equal(provider.status().lastDecision, 'once');
});

test('live provider reuses a session until the cwd changes', async () => {
  const { doFetch, calls } = fakeFetch([
    { body: { data: { id: 's-1' } } },
    { body: { data: { id: 's-2' } } },
  ]);
  const provider = createLiveOpenCodeProvider('http://127.0.0.1:8787', { fetch: doFetch });
  assert.equal(await provider.ensureSession('/repo-a'), 's-1');
  assert.equal(await provider.ensureSession('/repo-a'), 's-1');
  assert.equal(await provider.ensureSession('/repo-b'), 's-2');
  assert.equal(calls.length, 2);
});

test('concurrent ensureSession calls for one cwd share a single request', async () => {
  let calls = 0;
  const resolvers: Array<(response: Response) => void> = [];
  const doFetch = () => {
    calls += 1;
    return new Promise<Response>(resolve => { resolvers.push(resolve); });
  };
  const provider = createLiveOpenCodeProvider('http://127.0.0.1:8787', { fetch: doFetch as typeof fetch });
  const first = provider.ensureSession('/repo');
  const second = provider.ensureSession('/repo');
  assert.equal(calls, 1);
  resolvers[0]({
    ok: true, status: 200, json: async () => ({ data: { id: 's-1' } }),
  } as Response);
  assert.equal(await first, 's-1');
  assert.equal(await second, 's-1');
  assert.equal(provider.status().sessionID, 's-1');
});

test('stream assembler orders out-of-order deltas and ignores foreign messages', () => {
  const assembler = new OpenCodeStreamAssembler();
  const push = (data: Record<string, unknown>) => assembler.push({ type: 'session.text.delta', data });
  assembler.push({ type: 'session.text.started', data: { assistantMessageID: 'm-1' } });
  assert.equal(push({ assistantMessageID: 'm-1', ordinal: 2, delta: ' world' }), ' world');
  assert.equal(push({ assistantMessageID: 'm-1', ordinal: 0, delta: 'hello' }), 'hello world');
  assert.equal(push({ assistantMessageID: 'm-2', ordinal: 1, delta: 'ignored' }), null);
  assert.equal(assembler.text(), 'hello world');
  assert.equal(assembler.push({ type: 'session.text.ended', data: { assistantMessageID: 'm-1', ordinal: 2, text: ' world!' } }), 'hello world!');
});

test('an ended part replaces only its ordinal, not sibling parts', () => {
  const assembler = new OpenCodeStreamAssembler();
  assembler.push({ type: 'session.text.started', data: { assistantMessageID: 'm-1' } });
  assembler.push({ type: 'session.text.delta', data: { assistantMessageID: 'm-1', ordinal: 0, delta: 'intro ' } });
  assembler.push({ type: 'session.text.delta', data: { assistantMessageID: 'm-1', ordinal: 1, delta: 'body' } });
  assert.equal(assembler.push({ type: 'session.text.ended', data: { assistantMessageID: 'm-1', ordinal: 0, text: 'intro!' } }), 'intro!body');
});

test('a later assistant message keeps earlier per-message parts', () => {
  const assembler = new OpenCodeStreamAssembler();
  assembler.push({ type: 'session.text.started', data: { assistantMessageID: 'm-1' } });
  assembler.push({ type: 'session.text.delta', data: { assistantMessageID: 'm-1', ordinal: 0, delta: 'first' } });
  assembler.push({ type: 'session.text.ended', data: { assistantMessageID: 'm-1', text: 'first' } });
  assert.equal(assembler.push({ type: 'session.text.started', data: { assistantMessageID: 'm-2' } }), '');
  assert.equal(assembler.push({ type: 'session.text.delta', data: { assistantMessageID: 'm-2', ordinal: 0, delta: 'second' } }), 'second');
  assert.equal(assembler.text('m-1'), 'first');
  assert.equal(assembler.text('m-2'), 'second');
});

test('live provider surfaces HTTP failures and aborted requests', async () => {
  const failed = fakeFetch([{ status: 503, body: {} }]);
  const provider = createLiveOpenCodeProvider('http://127.0.0.1:8787', { fetch: failed.doFetch });
  await assert.rejects(provider.ensureSession('/repo'), /503/);

  const doFetch = (_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('request aborted')));
  });
  const aborted = createLiveOpenCodeProvider('http://127.0.0.1:8787', {
    fetch: doFetch as typeof fetch, timeoutMs: 5,
  });
  await assert.rejects(aborted.ensureSession('/repo'), /aborted/);
});

test('live provider subscribes to the daemon SSE seam and parses events', () => {
  const listeners = new Map<string, (event: { data: string }) => void>();
  let closed = false;
  const provider = createLiveOpenCodeProvider('http://127.0.0.1:8787', {
    eventSource: url => {
      assert.equal(url, 'http://127.0.0.1:8787/opencode/api/event');
      return {
        addEventListener: (type, listener) => { listeners.set(type, listener); },
        close: () => { closed = true; },
      };
    },
  });
  const received: OpenCodeEvent[] = [];
  const unsubscribe = provider.subscribe(event => received.push(event));
  listeners.get('message')!({ data: JSON.stringify({ type: 'permission.asked', data: { id: 'p-1' } }) });
  listeners.get('session.text.delta')!({ data: JSON.stringify({ type: 'session.text.delta', data: { delta: 'hi' } }) });
  listeners.get('message')!({ data: 'not json' });
  assert.deepEqual(received.map(event => event.type), ['permission.asked', 'session.text.delta']);
  unsubscribe();
  assert.equal(closed, true);
});

test('subscribers follow a provider swap from simulated to live', () => {
  const simulated = createSimulatedOpenCodeProvider();
  setOpenCodeProvider(simulated);
  const received: OpenCodeEvent[] = [];
  const emitted: Array<(event: { data: string }) => void> = [];
  let closed = false;
  const unsubscribe = subscribeOpenCode(event => received.push(event));
  const live = createLiveOpenCodeProvider('http://127.0.0.1:8787', {
    eventSource: () => ({
      addEventListener: (_type, listener) => { emitted.push(listener); },
      close: () => { closed = true; },
    }),
  });
  setOpenCodeProvider(live);
  try {
    assert.equal(emitted.length > 0, true, 'the live provider should open an SSE source on swap');
    emitted[0]({ data: JSON.stringify({ type: 'permission.asked', data: { id: 'p-2' } }) });
    assert.deepEqual(received.map(event => event.type), ['permission.asked']);
    unsubscribe();
    assert.equal(closed, true);
  } finally {
    setOpenCodeProvider(createSimulatedOpenCodeProvider());
  }
});

test('a remote page frames the public UI origin, a local page the loopback proxy', () => {
  const status = {
    opencodeUiUrl: 'http://127.0.0.1:8788/',
    opencodeUiPublicUrl: 'https://opencode.example/',
  };
  assert.equal(resolveUiUrl(status, '127.0.0.1'), 'http://127.0.0.1:8788/');
  assert.equal(resolveUiUrl(status, 'localhost'), 'http://127.0.0.1:8788/');
  assert.equal(resolveUiUrl(status, 'real-life.dev'), 'https://opencode.example/');
  assert.equal(resolveUiUrl({ opencodeUiUrl: 'http://127.0.0.1:8788/' }, 'real-life.dev'), 'http://127.0.0.1:8788/');
});
