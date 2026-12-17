import type { OfficeConfig } from '../types.ts';

/** Fixed WOPI protocol parameter; this bridge has no authentication layer. */
export const WOPI_ACCESS_TOKEN = 'rls-local';

const discoveryCache = new Map<string, Map<string, string>>();

/** Page-relative bases (`./wopi`) resolve against the deployed `/ui/` prefix,
 *  so one config works locally behind the dev proxy and on the public origin. */
export function absoluteBase(raw: string): string {
  const trimmed = raw.replace(/\/$/, '');
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  try {
    return new URL(trimmed, globalThis.location?.href ?? 'http://127.0.0.1/').href.replace(/\/$/, '');
  } catch {
    return trimmed;
  }
}

export function wopiFileUrl(wopiBaseUrl: string, name: string): string {
  return `${absoluteBase(wopiBaseUrl)}/wopi/files/${encodeURIComponent(name)}`;
}

export function wopiContentsUrl(wopiBaseUrl: string, name: string): string {
  return `${wopiFileUrl(wopiBaseUrl, name)}/contents`;
}

export function buildEditorUrl(urlsrc: string, wopiUrl: string, token: string = WOPI_ACCESS_TOKEN): string {
  const url = new URL(urlsrc);
  url.searchParams.set('WOPISrc', wopiUrl);
  url.searchParams.set('access_token', token);
  return url.toString();
}

function decodeXml(value: string): string {
  return value.replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'");
}

function tagAttributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  const attribute = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  for (const match of tag.matchAll(attribute)) {
    result[match[1].toLowerCase()] = decodeXml(match[3] ?? match[4] ?? '');
  }
  return result;
}

/** Parse Collabora's discovery XML into `ext:name` → `urlsrc` entries. */
export function parseDiscoveryActions(xml: string): Map<string, string> {
  const actions = new Map<string, string>();
  for (const match of xml.match(/<action\b[^>]*>/g) || []) {
    const attrs = tagAttributes(match);
    if (attrs.ext && attrs.name && attrs.urlsrc) actions.set(`${attrs.ext}:${attrs.name}`, attrs.urlsrc);
  }
  return actions;
}

/** Collabora's discovery action map, cached per WOPI proxy origin. */
export async function fetchDiscoveryActions(office: OfficeConfig): Promise<Map<string, string>> {
  if (!office.wopiBaseUrl) return new Map();
  // Collabora's own discovery endpoint has no CORS headers. The WOPI host
  // proxies it on its CORS-enabled origin and forwards the public Host.
  const proxy = absoluteBase(office.wopiBaseUrl);
  const cached = discoveryCache.get(proxy);
  if (cached) return cached;
  const response = await fetch(`${proxy}/hosting/discovery`);
  if (!response.ok) throw new Error(`Collabora discovery failed (HTTP ${response.status}) at ${proxy}`);
  const actions = parseDiscoveryActions(await response.text());
  discoveryCache.set(proxy, actions);
  return actions;
}

/** Resolve a browser editor URL from discovery, or null when office is unconfigured. */
export async function resolveEditorUrl(
  office: OfficeConfig,
  token: string = WOPI_ACCESS_TOKEN,
): Promise<string | null> {
  return resolveFileEditorUrl(office, office.document, token);
}

/** Resolve the editor URL for an explicit WOPI file (landing / template open). */
export async function resolveFileEditorUrl(
  office: OfficeConfig,
  document: string,
  token: string = WOPI_ACCESS_TOKEN,
): Promise<string | null> {
  if (!office.editorBaseUrl || !office.wopiBaseUrl || !document) return null;
  const ext = (document.split('.').pop() || 'docx').toLowerCase();
  const actions = await fetchDiscoveryActions(office);
  // Collabora 26.04 publishes `editnew`; older builds publish `edit`.
  const urlsrc = actions.get(`${ext}:edit`) || actions.get(`${ext}:editnew`)
    || (ext === 'docx' ? actions.get('docx:edit') : undefined);
  if (!urlsrc) throw new Error(`Collabora discovery has no ${ext} edit action`);

  const expected = new URL(absoluteBase(office.editorBaseUrl)).protocol;
  const actual = new URL(urlsrc).protocol;
  if (expected !== actual) {
    throw new Error(
      `Collabora discovery urlsrc ${urlsrc} uses ${actual} but editorBaseUrl ${office.editorBaseUrl} uses ${expected}; ` +
      'check the Collabora ssl termination configuration',
    );
  }

  // WOPISrc is fetched by Collabora itself, so a deployment can point it at a
  // container-reachable base while the browser keeps using the page origin.
  const serverBase = office.wopiServerBase?.trim() || office.wopiBaseUrl;
  return buildEditorUrl(urlsrc, wopiFileUrl(serverBase, document), token);
}

/** Pull the shared-document index from the WOPI host. */
export interface OfficeDocument {
  id: string;
  label: string;
}

/** Manifest entries with the display label the WOPI host already publishes. */
export async function fetchManifestEntries(url: string): Promise<OfficeDocument[]> {
  if (!url) return [];
  const response = await fetch(url);
  if (!response.ok) throw new Error(`manifest fetch failed (HTTP ${response.status}) at ${url}`);
  const data = await response.json() as { files?: unknown };
  if (!Array.isArray(data.files)) throw new Error(`manifest at ${url} has no files array`);
  return data.files
    .map(entry => {
      if (typeof entry === 'string') return { id: entry, label: entry };
      if (!entry || typeof entry !== 'object') return null;
      const record = entry as { id?: unknown; label?: unknown };
      if (typeof record.id !== 'string') return null;
      return { id: record.id, label: typeof record.label === 'string' ? record.label : record.id };
    })
    .filter((entry): entry is OfficeDocument => entry !== null)
    .sort((a, b) => a.label.localeCompare(b.label));
}

export async function fetchManifest(url: string): Promise<string[]> {
  if (!url) return [];
  const response = await fetch(url);
  if (!response.ok) throw new Error(`manifest fetch failed (HTTP ${response.status}) at ${url}`);
  const data = await response.json() as { files?: unknown };
  if (!Array.isArray(data.files)) throw new Error(`manifest at ${url} has no files array`);
  // The vault-root host returns { id, label, repo, path } entries; the legacy
  // flat-file host returns plain names. Both are WOPI file ids to the client.
  return data.files
    .map(entry => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string') {
        return (entry as { id: string }).id;
      }
      return null;
    })
    .filter((name): name is string => typeof name === 'string')
    .sort();
}
