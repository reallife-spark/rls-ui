import type { OpenCodeMessage, OpenCodePart } from './opencode-client.ts';

// Desktop port of the rls-mobile context ledger (rls-mobile ADR 0008). The
// mobile SDK exposes tool state as a nested object; the rls-ui provider already
// flattens input/output onto the part, so the ledger reads that shape directly.

export type ContextSource = 'prompt' | 'tool' | 'instruction' | 'config' | 'studio' | 'system';
export type ContextConfidence = 'observed' | 'inferred';
export type ContextKind = 'file' | 'folder';
export type TokenBasis = 'exact' | 'unavailable';

export interface ContextEntry {
  id: string;
  kind: ContextKind;
  name: string;
  /** Repo-relative path used for daemon reads, or an already-absolute path. */
  path: string;
  /** Full address on the OpenCode/daemon host when the repo root is known. */
  absolutePath?: string;
  parentPath: string;
  source: ContextSource;
  confidence: ContextConfidence;
  status: 'active' | 'historical';
  sessionId?: string;
  messageId?: string;
  partId?: string;
  mime?: string;
  url?: string;
  addedAt?: number;
  sizeBytes?: number;
  chars?: number;
  tokens?: number;
  tokenBasis: TokenBasis;
  tokenizer?: string;
  tokenReason?: string;
}

export interface ContextTotals {
  files: number;
  folders: number;
  observed: number;
  inferred: number;
  bytes: number;
  chars: number;
  exactTokens: number;
  tokenizedFiles: number;
  unavailableTokens: number;
}

export interface ContextSnapshot {
  sessionId?: string;
  entries: ContextEntry[];
  totals: ContextTotals;
  compacted: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

export function normalizeContextPath(value: string): string {
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw) return '';
  if (raw.startsWith('data:')) return raw;
  const slash = raw.startsWith('/') ? '/' : '';
  const parts = raw.replace(/^\/+/, '').split('/').filter(part => part !== '' && part !== '.');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '..') {
      if (out.length === 0) return slash ? `${slash}${parts.join('/')}` : parts.join('/');
      out.pop();
      continue;
    }
    out.push(part);
  }
  const joined = out.join('/');
  return slash ? `${slash}${joined}` : joined;
}

export function basename(path: string): string {
  const clean = normalizeContextPath(path);
  if (!clean) return path;
  if (clean.startsWith('data:')) return 'attachment';
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] || clean;
}

export function parentPath(path: string): string {
  const clean = normalizeContextPath(path);
  if (!clean || clean.startsWith('data:')) return '';
  const parts = clean.split('/').filter(Boolean);
  if (parts.length <= 1) return clean.startsWith('/') ? '/' : '';
  const parent = parts.slice(0, -1).join('/');
  return clean.startsWith('/') ? `/${parent}` : parent;
}

export function folderPathsFor(path: string): string[] {
  const clean = normalizeContextPath(path);
  if (!clean || clean.startsWith('data:')) return [];
  const absolute = clean.startsWith('/');
  const parts = clean.split('/').filter(Boolean);
  const folders: string[] = [];
  for (let i = 0; i < parts.length - 1; i += 1) {
    const current = parts.slice(0, i + 1).join('/');
    folders.push(absolute ? `/${current}` : current);
  }
  return folders;
}

function entrySort(a: ContextEntry, b: ContextEntry): number {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
  const byPath = a.path.localeCompare(b.path);
  if (byPath !== 0) return byPath;
  return (a.addedAt ?? 0) - (b.addedAt ?? 0);
}

/** The address a human and the local model should see. */
export function absoluteAddress(entry: Pick<ContextEntry, 'path' | 'absolutePath'>): string {
  if (entry.absolutePath) return entry.absolutePath;
  const clean = normalizeContextPath(entry.path);
  return clean.startsWith('/') ? clean : '';
}

export function displayAddress(entry: Pick<ContextEntry, 'path' | 'absolutePath'>): string {
  return absoluteAddress(entry) || entry.path;
}

export function withAbsolutePath(entry: ContextEntry, root?: string): ContextEntry {
  const clean = normalizeContextPath(entry.path);
  if (!clean || clean.startsWith('data:')) return entry;
  if (clean.startsWith('/')) {
    return entry.absolutePath === clean ? entry : { ...entry, absolutePath: clean };
  }
  if (!root) return entry;
  const absolutePath = `${root.replace(/\/+$/, '')}/${clean}`;
  return entry.absolutePath === absolutePath ? entry : { ...entry, absolutePath };
}

export function withAbsolutePaths(entries: ContextEntry[], root?: string): ContextEntry[] {
  return entries.map(entry => withAbsolutePath(entry, root));
}

/** Collapse the repo-relative and absolute view of the same file. */
export function dedupeByAddress(entries: ContextEntry[]): ContextEntry[] {
  const files = new Map<string, ContextEntry>();
  for (const entry of entries) {
    if (entry.kind !== 'file') continue;
    const key = absoluteAddress(entry) || normalizeContextPath(entry.path);
    if (!key) continue;
    const existing = files.get(key);
    if (!existing) {
      files.set(key, entry);
      continue;
    }
    const observed = (item: ContextEntry) => (item.confidence === 'observed' ? 2 : 1);
    if (observed(entry) > observed(existing)) {
      files.set(key, { ...entry, addedAt: existing.addedAt ?? entry.addedAt });
    }
  }
  return mergeContextEntries([], [...files.values()]);
}

function entryKey(entry: Pick<ContextEntry, 'kind' | 'path' | 'source' | 'sessionId'>): string {
  return [entry.sessionId ?? '', entry.kind, entry.source, normalizeContextPath(entry.path)].join('::');
}

function filePartEntry(part: OpenCodePart, message: OpenCodeMessage, sessionId?: string): ContextEntry | null {
  if (part.type !== 'file') return null;
  const filename = typeof part.filename === 'string' ? part.filename.trim() : '';
  const rawPath = filename
    || (typeof part.url === 'string' && part.url.startsWith('file://') ? part.url.slice('file://'.length) : '')
    || (typeof part.url === 'string' && !part.url.startsWith('data:') ? part.url : '')
    || filename;
  const path = normalizeContextPath(rawPath || `attachment/${message.id}-${part.mime}`);
  const name = filename || basename(path);
  const url = typeof part.url === 'string' ? part.url : undefined;
  const sizeBytes = typeof url === 'string' && url.startsWith('data:') ? estimateDataUrlBytes(url) : undefined;
  return {
    id: `file:${sessionId ?? ''}:${message.id}:${path}`,
    kind: 'file',
    name,
    path,
    parentPath: parentPath(path),
    source: 'prompt',
    confidence: 'observed',
    status: 'active',
    sessionId,
    messageId: message.id,
    mime: typeof part.mime === 'string' ? part.mime : undefined,
    url,
    addedAt: message.createdAt,
    sizeBytes,
    tokenBasis: 'unavailable',
    tokenReason: 'exact tokenizer missing',
  };
}

export function estimateDataUrlBytes(url: string): number | undefined {
  const match = /^data:[^,]*,(.*)$/s.exec(url);
  if (!match) return undefined;
  const data = match[1] ?? '';
  const isBase64 = /;base64,/i.test(url);
  if (!isBase64) {
    try {
      return decodeURIComponent(data).length;
    } catch {
      return data.length;
    }
  }
  const clean = data.replace(/\s+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(data: string): string {
  const clean = data.replace(/\s+/g, '');
  let output = '';
  for (let index = 0; index < clean.length; index += 4) {
    const chunk = clean.slice(index, index + 4);
    const first = BASE64_ALPHABET.indexOf(chunk[0] ?? '');
    const second = BASE64_ALPHABET.indexOf(chunk[1] ?? '');
    const third = BASE64_ALPHABET.indexOf(chunk[2] ?? '');
    const fourth = BASE64_ALPHABET.indexOf(chunk[3] ?? '');
    if (first < 0 || second < 0) continue;
    output += String.fromCharCode((first << 2) | (second >> 4));
    if (chunk[2] === '=') break;
    if (third < 0) continue;
    output += String.fromCharCode(((second & 0x0f) << 4) | (third >> 2));
    if (chunk[3] === '=') break;
    if (fourth < 0) continue;
    output += String.fromCharCode(((third & 0x03) << 6) | fourth);
  }
  try {
    return decodeURIComponent(escape(output));
  } catch {
    return output;
  }
}

export function dataUrlText(url: string): string | undefined {
  const match = /^data:([^,]*),(.*)$/s.exec(url);
  if (!match) return undefined;
  if (/;base64,/i.test(match[1] ?? '')) return decodeBase64(match[2] ?? '');
  try {
    return decodeURIComponent(match[2] ?? '');
  } catch {
    return match[2] ?? '';
  }
}

export function isTextMime(mime?: string): boolean {
  if (!mime) return true;
  return /^(text\/|application\/(json|javascript|typescript|x-sh|x-yaml|toml|xml)|image\/svg\+xml)/i.test(mime);
}

export function entriesFromMessages(messages: OpenCodeMessage[], sessionId?: string): ContextEntry[] {
  const out: ContextEntry[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      const entry = filePartEntry(part, message, sessionId);
      if (entry) out.push(entry);
    }
  }
  return mergeContextEntries([], out);
}

export function inferredEntry(path: string, source: ContextSource, sessionId?: string, now = Date.now()): ContextEntry {
  const clean = normalizeContextPath(path);
  return {
    id: `inferred:${source}:${sessionId ?? ''}:${clean}`,
    kind: 'file',
    name: basename(clean),
    path: clean,
    parentPath: parentPath(clean),
    source,
    confidence: 'inferred',
    status: 'active',
    sessionId,
    addedAt: now,
    tokenBasis: 'unavailable',
    tokenReason: 'exact tokenizer missing',
  };
}

export function mergeContextEntries(previous: ContextEntry[], incoming: ContextEntry[]): ContextEntry[] {
  const map = new Map<string, ContextEntry>();
  for (const entry of previous) map.set(entryKey(entry), { ...entry, path: normalizeContextPath(entry.path) });
  for (const entry of incoming) {
    const normalized = { ...entry, path: normalizeContextPath(entry.path), parentPath: parentPath(entry.path), name: entry.name || basename(entry.path) };
    const key = entryKey(normalized);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, normalized);
      continue;
    }
    map.set(key, {
      ...existing,
      ...normalized,
      id: existing.id || normalized.id,
      addedAt: existing.addedAt ?? normalized.addedAt,
      sizeBytes: normalized.sizeBytes ?? existing.sizeBytes,
      chars: normalized.chars ?? existing.chars,
      tokens: normalized.tokens ?? existing.tokens,
      tokenBasis: normalized.tokenBasis === 'exact' ? 'exact' : existing.tokenBasis,
      tokenizer: normalized.tokenizer ?? existing.tokenizer,
      tokenReason: normalized.tokenReason ?? existing.tokenReason,
      url: normalized.url ?? existing.url,
      mime: normalized.mime ?? existing.mime,
      status: normalized.status ?? existing.status,
    });
  }

  const files = [...map.values()].filter(entry => entry.kind === 'file');
  const folders = new Map<string, ContextEntry>();
  for (const file of files) {
    for (const folder of folderPathsFor(file.path)) {
      const key = `folder::${file.sessionId ?? ''}::${folder}`;
      if (folders.has(key)) continue;
      folders.set(key, {
        id: key,
        kind: 'folder',
        name: basename(folder),
        path: folder,
        parentPath: parentPath(folder),
        source: file.source,
        confidence: file.confidence,
        status: 'active',
        sessionId: file.sessionId,
        addedAt: file.addedAt,
        tokenBasis: 'unavailable',
      });
    }
  }
  return [...folders.values(), ...files].sort(entrySort);
}

export function summarizeContext(entries: ContextEntry[]): ContextTotals {
  const files = entries.filter(entry => entry.kind === 'file');
  const folders = entries.filter(entry => entry.kind === 'folder');
  return {
    files: files.length,
    folders: folders.length,
    observed: files.filter(entry => entry.confidence === 'observed').length,
    inferred: files.filter(entry => entry.confidence === 'inferred').length,
    bytes: files.reduce((sum, entry) => sum + (entry.sizeBytes ?? 0), 0),
    chars: files.reduce((sum, entry) => sum + (entry.chars ?? 0), 0),
    exactTokens: files.reduce((sum, entry) => sum + (entry.tokenBasis === 'exact' ? (entry.tokens ?? 0) : 0), 0),
    tokenizedFiles: files.filter(entry => entry.tokenBasis === 'exact' && typeof entry.tokens === 'number').length,
    unavailableTokens: files.filter(entry => entry.tokenBasis !== 'exact').length,
  };
}

export function contextSnapshot(sessionId: string | undefined, entries: ContextEntry[], compacted = false): ContextSnapshot {
  return { sessionId, entries, totals: summarizeContext(entries), compacted };
}

export function upsertObservedFile(previous: ContextEntry[], file: {
  sessionId?: string;
  path: string;
  source: ContextSource;
  addedAt?: number;
  sizeBytes?: number;
  chars?: number;
  mime?: string;
  url?: string;
}): ContextEntry[] {
  const clean = normalizeContextPath(file.path);
  if (!clean) return previous;
  const entry: ContextEntry = {
    id: `observed:${file.source}:${file.sessionId ?? ''}:${clean}`,
    kind: 'file',
    name: basename(clean),
    path: clean,
    parentPath: parentPath(clean),
    source: file.source,
    confidence: 'observed',
    status: 'active',
    sessionId: file.sessionId,
    addedAt: file.addedAt,
    sizeBytes: file.sizeBytes,
    chars: file.chars,
    mime: file.mime,
    url: file.url,
    tokenBasis: 'unavailable',
    tokenReason: 'exact tokenizer missing',
  };
  return mergeContextEntries(previous, [entry]);
}

export function formatTokenCount(entry: Pick<ContextEntry, 'tokenBasis' | 'tokens'>): string {
  if (entry.tokenBasis === 'exact' && typeof entry.tokens === 'number') return String(entry.tokens);
  return '—';
}

export function formatBytes(size?: number): string {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function withTokenCounts(entries: ContextEntry[], tokenized: Record<string, ContextEntry>): ContextEntry[] {
  return entries.map(entry => {
    const update = tokenized[entry.id];
    if (!update) return entry;
    return { ...entry, ...update };
  });
}
