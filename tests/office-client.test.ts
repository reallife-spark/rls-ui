import assert from 'node:assert/strict';
import test from 'node:test';

import { createOfficeClient, getOfficeClient, setOfficeClient } from '../src/data/office-client.ts';
import type { DaemonStatus } from '../src/data/daemon.ts';
import type { DaemonConfig } from '../src/types.ts';

const enabled: DaemonConfig = { baseUrl: 'http://127.0.0.1:8787/', enabled: true };
const withOffice: DaemonStatus = { available: true, version: '0.1.0', capabilities: ['files', 'graph', 'office'] };
const withoutOffice: DaemonStatus = { available: true, version: '0.1.0', capabilities: ['files', 'graph'] };
const daemon = (status: DaemonStatus) => ({ status: () => status, probe: async () => status });

test('disabled daemon never sends an office write request', async () => {
  let calls = 0;
  const client = createOfficeClient(
    { baseUrl: 'http://127.0.0.1:8787', enabled: false },
    daemon(withOffice),
    { fetch: (() => { calls += 1; throw new Error('unexpected fetch'); }) as typeof fetch },
  );
  assert.equal(client.status().available, false);
  const result = await client.write('create', 'report.docx', 'text');
  assert.equal(result.ok, false);
  assert.match(result.error || '', /unavailable/);
  assert.equal(calls, 0);
});

test('available daemon without the office capability stays offline', async () => {
  let calls = 0;
  const client = createOfficeClient(enabled, daemon(withoutOffice), {
    fetch: (() => { calls += 1; throw new Error('unexpected fetch'); }) as typeof fetch,
  });
  assert.equal(client.status().available, false);
  assert.equal((await client.write('append', 'report.docx', 'text')).ok, false);
  assert.equal(calls, 0);
});

test('create posts name and text to the daemon office endpoint', async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const client = createOfficeClient(enabled, daemon(withOffice), {
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return {
        ok: true, status: 200,
        json: async () => ({ ok: true, status: 'created', name: 'report.docx', editorUrl: 'http://editor/view' }),
      } as Response;
    }) as typeof fetch,
  });
  const result = await client.write('create', 'report.docx', 'First section');
  assert.equal(result.ok, true);
  assert.equal(result.status, 'created');
  assert.equal(result.editorUrl, 'http://editor/view');
  assert.deepEqual(calls, [{
    url: 'http://127.0.0.1:8787/api/office/create',
    body: { name: 'report.docx', text: 'First section' },
  }]);
});

test('append uses the encoded document path and carries only text', async () => {
  const calls: string[] = [];
  const client = createOfficeClient(enabled, daemon(withOffice), {
    fetch: (async (url: string | URL | Request) => {
      calls.push(String(url));
      return { ok: true, status: 200, json: async () => ({ ok: true, status: 'appended', name: 'a b.docx' }) } as Response;
    }) as typeof fetch,
  });
  const result = await client.write('append', 'a b.docx', 'More');
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ['http://127.0.0.1:8787/api/office/a%20b.docx/append']);
});

test('a held WOPI lock is surfaced as a locked result', async () => {
  const client = createOfficeClient(enabled, daemon(withOffice), {
    fetch: (async (): Promise<Response> => ({
      ok: false, status: 409,
      json: async () => ({ ok: false, locked: true, error: 'document is open in Collabora; ask the operator to close it' }),
    } as unknown as Response)) as typeof fetch,
  });
  const result = await client.write('append', 'locked.docx', 'Should not land');
  assert.equal(result.ok, false);
  assert.equal(result.locked, true);
  assert.match(result.error || '', /open in Collabora/);
});

test('a non-JSON failure becomes an error result, not a thrown rejection', async () => {
  const client = createOfficeClient(enabled, daemon(withOffice), {
    fetch: (async (): Promise<Response> => ({
      ok: false, status: 502, json: async () => { throw new Error('bad json'); },
    } as unknown as Response)) as typeof fetch,
  });
  const result = await client.write('create', 'report.docx', 'text');
  assert.equal(result.ok, false);
  assert.match(result.error || '', /HTTP 502/);
});

test('the active office client follows a late daemon probe', async () => {
  setOfficeClient(createOfficeClient({ baseUrl: '', enabled: false }, daemon(withoutOffice)));
  assert.equal(getOfficeClient().status().available, false);
  setOfficeClient(createOfficeClient(enabled, daemon(withOffice)));
  assert.equal(getOfficeClient().status().available, true);
  setOfficeClient(createOfficeClient({ baseUrl: '', enabled: false }, daemon(withoutOffice)));
});
