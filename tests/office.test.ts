import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildEditorUrl,
  fetchManifest,
  parseDiscoveryActions,
  resolveEditorUrl,
  wopiContentsUrl,
  wopiFileUrl,
} from '../src/data/office.ts';
import type { OfficeConfig } from '../src/types.ts';

const config = (over: Partial<OfficeConfig> = {}): OfficeConfig => ({
  editorBaseUrl: '', wopiBaseUrl: '', manifestUrl: '', document: 'welcome.docx', ...over,
});

function stubFetch(responses: Record<string, { body?: string; status?: number }>) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const response = responses[url];
    if (!response) return new Response('not found', { status: 404 });
    return new Response(response.body ?? '', { status: response.status ?? 200 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const discovery = (urlsrc: string) => `<?xml version="1.0" encoding="UTF-8"?>
<discovery version="1.0"><net-zone name="external-http"><app name="wordprocessing">
<action ext="doc" name="edit" urlsrc="http://unused/legacy.html?"/>
<action ext="docx" name="view" urlsrc="http://unused/view.html?"/>
<action ext="docx" name="edit" urlsrc="${urlsrc}"/>
</app></net-zone></discovery>`;

test('wopiFileUrl encodes document names and wopiContentsUrl appends the contents path', () => {
  assert.equal(wopiFileUrl('http://wopi:8090', 'my doc.docx'), 'http://wopi:8090/wopi/files/my%20doc.docx');
  assert.equal(wopiContentsUrl('http://wopi:8090', 'my doc.docx'), 'http://wopi:8090/wopi/files/my%20doc.docx/contents');
});

test('buildEditorUrl appends WOPISrc and a non-secret token without duplicating the query marker', () => {
  const built = buildEditorUrl(
    'http://host:9980/browser/abc/cool.html?', 'http://wopi:8090/wopi/files/welcome.docx', 'rls.human.abc.QWRh');
  const url = new URL(built);
  assert.equal(url.searchParams.get('WOPISrc'), 'http://wopi:8090/wopi/files/welcome.docx');
  assert.equal(url.searchParams.get('access_token'), 'rls.human.abc.QWRh');
  assert.equal((built.match(/\?/g) || []).length, 1);
});

test('resolveEditorUrl can use a per-seat token from the collaboration daemon', async () => {
  const stub = stubFetch({
    'http://wopi-seat:8090/hosting/discovery': { body: discovery('http://editor-seat:9980/browser/rev/cool.html?') },
  });
  try {
    const result = await resolveEditorUrl(config({
      editorBaseUrl: 'http://editor-seat:9980', wopiBaseUrl: 'http://wopi-seat:8090',
    }), 'rls.assistant.abc.T3Blbg');
    assert.ok(result);
    assert.equal(new URL(result!).searchParams.get('access_token'), 'rls.assistant.abc.T3Blbg');
  } finally {
    stub.restore();
  }
});

test('parseDiscoveryActions selects the docx edit action and ignores view and other extensions', () => {
  const actions = parseDiscoveryActions(discovery('http://host:9980/browser/rev/cool.html?'));
  assert.equal(actions.get('docx:edit'), 'http://host:9980/browser/rev/cool.html?');
  assert.notEqual(actions.get('docx:view'), 'http://host:9980/browser/rev/cool.html?');
  assert.equal(actions.has('doc:edit'), true);
});

test('resolveEditorUrl returns null without fetching when office endpoints are unset', async () => {
  const stub = stubFetch({});
  try {
    assert.equal(await resolveEditorUrl(config()), null);
    assert.deepEqual(stub.calls, []);
  } finally {
    stub.restore();
  }
});

test('resolveEditorUrl builds the editor URL from the CORS discovery proxy for the configured document', async () => {
  const stub = stubFetch({
    'http://wopi-ok:8090/hosting/discovery': { body: discovery('http://editor-ok:9980/browser/rev/cool.html?') },
  });
  try {
    const result = await resolveEditorUrl(config({
      editorBaseUrl: 'http://editor-ok:9980',
      wopiBaseUrl: 'http://wopi-ok:8090',
      document: 'my doc.docx',
    }));
    assert.ok(result);
    const url = new URL(result!);
    assert.equal(url.origin + url.pathname, 'http://editor-ok:9980/browser/rev/cool.html');
    assert.equal(url.searchParams.get('WOPISrc'), 'http://wopi-ok:8090/wopi/files/my%20doc.docx');
    assert.equal(url.searchParams.get('access_token'), 'rls-local');
    assert.deepEqual(stub.calls, ['http://wopi-ok:8090/hosting/discovery']);
  } finally {
    stub.restore();
  }
});

test('resolveEditorUrl accepts the editnew action used by Collabora 26.04', async () => {
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<discovery version="1.0"><net-zone name="external-http"><app name="wordprocessing">
<action ext="docx" name="view" urlsrc="http://unused/view.html?"/>
<action ext="docx" name="editnew" urlsrc="http://editor-new:9980/browser/rev/cool.html?"/>
</app></net-zone></discovery>`;
  const stub = stubFetch({ 'http://wopi-editnew:8090/hosting/discovery': { body } });
  try {
    const result = await resolveEditorUrl(config({
      editorBaseUrl: 'http://editor-new:9980',
      wopiBaseUrl: 'http://wopi-editnew:8090',
    }));
    assert.ok(result);
    const url = new URL(result!);
    assert.equal(url.origin + url.pathname, 'http://editor-new:9980/browser/rev/cool.html');
    assert.equal(url.searchParams.get('WOPISrc'), 'http://wopi-editnew:8090/wopi/files/welcome.docx');
  } finally {
    stub.restore();
  }
});

test('resolveEditorUrl rejects an https urlsrc on an http Collabora origin with a diagnostic', async () => {
  const stub = stubFetch({
    'http://wopi-scheme-bad:8090/hosting/discovery': { body: discovery('https://scheme-bad:9980/browser/rev/cool.html?') },
  });
  try {
    await assert.rejects(
      resolveEditorUrl(config({ editorBaseUrl: 'http://scheme-bad:9980', wopiBaseUrl: 'http://wopi-scheme-bad:8090' })),
      /https:\/\/scheme-bad:9980[\s\S]*http:\/\/scheme-bad:9980/,
    );
  } finally {
    stub.restore();
  }
});

test('fetchManifest returns sorted names and rejects a non-OK response', async () => {
  const ok = stubFetch({ 'http://manifest-ok:8090/manifest.json': { body: '{"files":["z.docx","a.docx"]}' } });
  try {
    assert.deepEqual(await fetchManifest('http://manifest-ok:8090/manifest.json'), ['a.docx', 'z.docx']);
  } finally {
    ok.restore();
  }
  const bad = stubFetch({ 'http://manifest-bad:8090/manifest.json': { status: 503 } });
  try {
    await assert.rejects(fetchManifest('http://manifest-bad:8090/manifest.json'), /503/);
  } finally {
    bad.restore();
  }
});
