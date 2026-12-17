import type { ContextEntry } from './context-ledger.ts';

export type TokenCountResult =
  | { ok: true; tokens: number; tokenizer: string; model: string; bytes?: number; chars?: number }
  | { ok: false; reason: string };

export const TOKENIZE_CAPABILITY = 'tokenize';

export interface TokenizeResponse {
  ok?: boolean;
  tokens?: unknown;
  tokenizer?: unknown;
  model?: unknown;
  bytes?: unknown;
  chars?: unknown;
  error?: unknown;
}

export function tokenizeUrl(daemonUrl: string): string {
  return `${daemonUrl.replace(/\/+$/, '')}/api/tokenize`;
}

export function parseTokenizeResponse(payload: unknown): TokenCountResult {
  if (!payload || typeof payload !== 'object') return { ok: false, reason: 'invalid tokenizer response' };
  const response = payload as TokenizeResponse;
  const tokens = response.tokens;
  if (response.ok === false || typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) {
    return { ok: false, reason: typeof response.error === 'string' && response.error ? response.error : 'tokenizer unavailable' };
  }
  const tokenizer = typeof response.tokenizer === 'string' && response.tokenizer ? response.tokenizer : 'daemon';
  const model = typeof response.model === 'string' ? response.model : '';
  return {
    ok: true,
    tokens: Math.floor(tokens),
    tokenizer,
    model,
    bytes: typeof response.bytes === 'number' ? response.bytes : undefined,
    chars: typeof response.chars === 'number' ? response.chars : undefined,
  };
}

export function applyTokenCount(entry: ContextEntry, result: TokenCountResult): ContextEntry {
  if (!result.ok) {
    return { ...entry, tokenBasis: 'unavailable', tokenReason: result.reason, tokens: undefined, tokenizer: undefined };
  }
  return {
    ...entry,
    tokenBasis: 'exact',
    tokens: result.tokens,
    tokenizer: result.tokenizer,
    tokenReason: undefined,
    chars: result.chars ?? entry.chars,
    sizeBytes: result.bytes ?? entry.sizeBytes,
  };
}

export function contentFingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16)}:${text.length}`;
}

export function exactTokenCacheKey(entry: ContextEntry, model: string, fingerprint = ''): string {
  return [model, fingerprint, entry.sessionId ?? '', entry.path, entry.url ?? '', entry.sizeBytes ?? '', entry.chars ?? ''].join('::');
}

export function createExactTokenCounter(opts: {
  fetch: (url: string, init?: { method?: string; body?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
  daemonUrl: string;
  canTokenize: () => boolean;
  model: () => string;
}): {
  supported: () => boolean;
  count: (entry: ContextEntry, text: string) => Promise<{ entry: ContextEntry; result: TokenCountResult }>;
  clear: () => void;
} {
  const cache = new Map<string, TokenCountResult>();

  const count = async (entry: ContextEntry, text: string) => {
    const model = opts.model();
    if (!opts.canTokenize()) {
      const result: TokenCountResult = { ok: false, reason: 'tokenize capability missing' };
      return { entry: applyTokenCount(entry, result), result };
    }
    if (!model) {
      const result: TokenCountResult = { ok: false, reason: 'model unavailable' };
      return { entry: applyTokenCount(entry, result), result };
    }
    const key = exactTokenCacheKey(entry, model, contentFingerprint(text));
    const cached = cache.get(key);
    if (cached) return { entry: applyTokenCount(entry, cached), result: cached };
    try {
      const response = await opts.fetch(tokenizeUrl(opts.daemonUrl), {
        method: 'POST',
        body: JSON.stringify({ model, text }),
        headers: { 'Content-Type': 'application/json' },
      });
      const payload = await response.json();
      const result = parseTokenizeResponse(payload);
      if (result.ok) cache.set(key, result);
      return { entry: applyTokenCount(entry, result), result };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const result: TokenCountResult = { ok: false, reason: `tokenizer request failed: ${reason}` };
      return { entry: applyTokenCount(entry, result), result };
    }
  };

  return {
    supported: () => opts.canTokenize() && !!opts.model(),
    count,
    clear: () => cache.clear(),
  };
}
