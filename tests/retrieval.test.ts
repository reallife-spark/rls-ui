import assert from 'node:assert/strict';
import test from 'node:test';

import {
  contextPayload, normalizeRetrieval, RETRIEVAL_DEFAULTS, scopePath, LOCAL_AI_DEFAULTS, normalizeLocalAi,
} from '../src/data/local-ai.ts';
import {
  contextHealthUrl, contextPrefixUrl, contextSearchUrl, parseRetrievalPreview, searchContext,
} from '../src/data/retrieval-client.ts';
import type { RetrievalConfig } from '../src/types.ts';

const both: RetrievalConfig = {
  rag: 'hybrid', cag: 'spine', fusion: 'dual', scope: 'home', sources: ['repo', 'home'], budget: 6000, limit: 8,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('retrieval defaults are inert so chat is unchanged out of the box', () => {
  assert.equal(RETRIEVAL_DEFAULTS.rag, 'off');
  assert.equal(RETRIEVAL_DEFAULTS.cag, 'off');
  assert.equal(RETRIEVAL_DEFAULTS.fusion, 'fused');
  assert.deepEqual(LOCAL_AI_DEFAULTS.retrieval, RETRIEVAL_DEFAULTS);
});

test('normalizeRetrieval accepts valid values and rejects the rest', () => {
  assert.deepEqual(normalizeRetrieval(undefined), RETRIEVAL_DEFAULTS);
  assert.deepEqual(normalizeRetrieval('nope'), RETRIEVAL_DEFAULTS);
  assert.deepEqual(normalizeRetrieval({
    rag: 'agentic', cag: 'docs', fusion: 'evidence', scope: 'repos',
    sources: ['home', 'device', 'bogus'], budget: 2048, limit: 3,
  }), {
    rag: 'agentic', cag: 'docs', fusion: 'evidence', scope: 'repos',
    sources: ['home', 'device'], budget: 2048, limit: 3,
  });
  // A bad mode falls back per field, not wholesale.
  assert.equal(normalizeRetrieval({ rag: 'telepathic', cag: 'session' }).cag, 'session');
  // Bounds are clamped and an empty source list keeps the repo floor.
  const clamped = normalizeRetrieval({ budget: 10, limit: 500, sources: [] });
  assert.equal(clamped.budget, 1024);
  assert.equal(clamped.limit, 20);
  assert.deepEqual(clamped.sources, ['repo']);
});

test('normalizeLocalAi carries the retrieval block', () => {
  const config = normalizeLocalAi({ modelId: 'x', retrieval: { rag: 'prefetch', cag: 'profile' } });
  assert.equal(config.retrieval.rag, 'prefetch');
  assert.equal(config.retrieval.cag, 'profile');
  assert.equal(config.retrieval.fusion, 'fused');
  assert.equal(normalizeLocalAi({}).retrieval.rag, 'off');
});

test('scope widens to the layers it implies', () => {
  assert.deepEqual(scopePath('context'), ['context']);
  assert.deepEqual(scopePath('repos'), ['repos', 'context']);
  assert.deepEqual(scopePath('home'), ['home', 'repos', 'context']);
});

test('contextPayload matches the daemon contract', () => {
  assert.deepEqual(contextPayload(both, 'rls-ui'), {
    repo: 'rls-ui', rag: 'hybrid', cag: 'spine', fusion: 'dual',
    scope: ['home', 'repos', 'context'], sources: ['repo', 'home'], budget: 6000, limit: 8,
  });
  const withoutRepo = contextPayload(both);
  assert.equal('repo' in withoutRepo, false);
});

test('endpoint helpers trim trailing slashes', () => {
  assert.equal(contextSearchUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787/api/context/search');
  assert.equal(contextPrefixUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787/api/context/prefix');
  assert.equal(contextHealthUrl('http://h:1//'), 'http://h:1/api/context/health');
});

test('parseRetrievalPreview reads hits and tolerates junk', () => {
  const preview = parseRetrievalPreview({
    mode: 'hybrid',
    count: 1,
    hits: [{
      path: '05_Knowledge/MEMORY.md', line_start: 12, line_end: 18,
      title: 'Memory', heading: 'Standing state', score: 0.8, snippet: 'text',
    }],
    text: '[RAG:05_Knowledge/MEMORY.md:12] …',
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.count, 1);
  assert.equal(preview.hits[0].path, '05_Knowledge/MEMORY.md');
  assert.equal(preview.hits[0].lineStart, 12);

  const junk = parseRetrievalPreview({ hits: [{ path: 42 }, {}], count: 'many' });
  assert.equal(junk.hits.length, 0);
  assert.equal(junk.count, 0);

  assert.equal(parseRetrievalPreview(null).ok, false);
  const failed = parseRetrievalPreview({ error: 'bridge down' });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'bridge down');
});

test('the repo fallback counts as a usable preview and stays visibly degraded', () => {
  const preview = parseRetrievalPreview({
    mode: 'repo-fallback', degraded: true, error: 'connection refused',
    text: '[RAG:doc.md:1] the delta value is 7',
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.degraded, true);
  assert.equal(preview.error, 'connection refused');
});

test('searchContext posts the settings and returns the parsed preview', async () => {
  const seen: { url?: string; body?: unknown } = {};
  const fetchMock: typeof fetch = async (input, init) => {
    seen.url = String(input);
    seen.body = JSON.parse(String(init?.body));
    return jsonResponse({
      mode: 'hybrid', count: 1,
      hits: [{ path: 'a.md', line_start: 1, line_end: 2, snippet: 'x' }],
      text: '[RAG:a.md:1] x',
    });
  };
  const preview = await searchContext('http://127.0.0.1:8787', 'why', both, 'rls-ui', fetchMock);
  assert.equal(preview.ok, true);
  assert.equal(preview.count, 1);
  assert.equal(seen.url, 'http://127.0.0.1:8787/api/context/search');
  assert.deepEqual((seen.body as { context: Record<string, unknown> }).context.sources, ['repo', 'home']);
});

test('searchContext never throws: a transport failure becomes a preview error', async () => {
  const failing: typeof fetch = async () => { throw new Error('ECONNREFUSED'); };
  const preview = await searchContext('http://127.0.0.1:8787', 'why', both, 'rls-ui', failing);
  assert.equal(preview.ok, false);
  assert.match(preview.error, /ECONNREFUSED/);

  const noUrl = await searchContext('', 'why', both, 'rls-ui', failing);
  assert.equal(noUrl.ok, false);
  assert.match(noUrl.error, /daemon URL/);

  const badStatus: typeof fetch = async () => jsonResponse({ error: 'retrieval bridge is not configured' }, 502);
  const rejected = await searchContext('http://127.0.0.1:8787', 'why', both, 'rls-ui', badStatus);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /not configured/);
});
