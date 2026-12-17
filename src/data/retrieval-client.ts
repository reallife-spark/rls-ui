import { contextPayload } from './local-ai.ts';
import type { RetrievalConfig } from '../types.ts';

/**
 * Client for the daemon's retrieval seam. The daemon owns the index access
 * (it talks to the Home bridge with a read-only role), so the cockpit only
 * posts a query plus the current settings and renders the answer.
 *
 *   POST <daemon>/api/context/search   { query, context }
 *   POST <daemon>/api/context/prefix   { repo, cag, budget }
 *   GET  <daemon>/api/context/health
 */
export const RETRIEVAL_CAPABILITY = 'retrieval';

export function contextSearchUrl(daemonUrl: string): string {
  return `${daemonUrl.replace(/\/+$/, '')}/api/context/search`;
}

export function contextPrefixUrl(daemonUrl: string): string {
  return `${daemonUrl.replace(/\/+$/, '')}/api/context/prefix`;
}

export function contextHealthUrl(daemonUrl: string): string {
  return `${daemonUrl.replace(/\/+$/, '')}/api/context/health`;
}

export interface RetrievalHit {
  path: string;
  lineStart: number;
  lineEnd: number;
  title: string;
  heading: string;
  score: number;
  snippet: string;
}

export interface RetrievalPreview {
  ok: boolean;
  mode: string;
  degraded: boolean;
  count: number;
  hits: RetrievalHit[];
  text: string;
  error: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/** parseRetrievalPreview is total: a malformed payload becomes an honest failure. */
export function parseRetrievalPreview(payload: unknown): RetrievalPreview {
  const input = asRecord(payload);
  if (typeof input.error === 'string' && input.error && input.mode === undefined) {
    return { ok: false, mode: 'error', degraded: false, count: 0, hits: [], text: '', error: input.error };
  }
  const rawHits = Array.isArray(input.hits) ? input.hits : [];
  const hits: RetrievalHit[] = rawHits.map(raw => {
    const hit = asRecord(raw);
    return {
      path: asString(hit.path),
      lineStart: asNumber(hit.line_start),
      lineEnd: asNumber(hit.line_end),
      title: asString(hit.title),
      heading: asString(hit.heading),
      score: asNumber(hit.score),
      snippet: asString(hit.snippet),
    };
  }).filter(hit => hit.path !== '');
  const mode = asString(input.mode, 'unknown');
  const degraded = input.degraded === true;
  const text = asString(input.text);
  // The repo fallback answers with text and no structured hits; that is still
  // a usable preview, so it counts as ok while staying visibly degraded.
  const ok = mode === 'repo-fallback' ? text !== '' : hits.length > 0 || mode === 'hybrid';
  return {
    ok,
    mode,
    degraded,
    count: typeof input.count === 'number' ? input.count : hits.length,
    hits,
    text,
    error: asString(input.error),
  };
}

export async function searchContext(
  daemonUrl: string,
  query: string,
  retrieval: RetrievalConfig,
  repo: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RetrievalPreview> {
  const url = contextSearchUrl(daemonUrl);
  if (!daemonUrl.trim()) {
    return { ok: false, mode: 'error', degraded: false, count: 0, hits: [], text: '', error: 'no daemon URL configured' };
  }
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, context: contextPayload(retrieval, repo) }),
    });
    const payload: unknown = await response.json();
    if (!response.ok) {
      const error = asString(asRecord(payload).error, `HTTP ${response.status}`);
      return { ok: false, mode: 'error', degraded: false, count: 0, hits: [], text: '', error };
    }
    return parseRetrievalPreview(payload);
  } catch (error) {
    return {
      ok: false,
      mode: 'error',
      degraded: false,
      count: 0,
      hits: [],
      text: '',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
