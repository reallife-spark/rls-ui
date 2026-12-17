import type {
  CagMode,
  DaemonConfig,
  FusionMode,
  LocalAiConfig,
  RagMode,
  RetrievalConfig,
  RetrievalScope,
  RetrievalSource,
} from '../types.ts';

/**
 * Desktop adaptation of the mobile Local AI catalog. The mobile app runs the
 * LiteRT bundle on-device; the desktop has no such runtime, so this module
 * talks to an optional adapter service instead of pretending the phone
 * runtime exists. When no adapter is configured every action reports an
 * honest unavailable state.
 */
export type LocalModelId = 'gemma-4-e2b' | 'gemma-4-e4b' | 'gemma-3n-e2b' | 'gemma3-1b' | 'qwen2.5-1.5b';

export interface LocalModel {
  id: LocalModelId;
  name: string;
  bundle: string;
  bytes: number;
  minRamGb: number;
  contextTokens: number;
  image: boolean;
  audio: boolean;
  licence: string;
  rank: number;
}

export const LOCAL_MODELS: readonly LocalModel[] = [
  {
    id: 'gemma-4-e2b', name: 'Gemma 4 E2B', bundle: 'gemma-4-E2B-it.litertlm',
    bytes: 2_588_147_712, minRamGb: 8, contextTokens: 32_000, image: true, audio: true,
    licence: 'Gemma Terms of Use', rank: 1,
  },
  {
    id: 'gemma-4-e4b', name: 'Gemma 4 E4B', bundle: 'gemma-4-E4B-it.litertlm',
    bytes: 3_659_530_240, minRamGb: 12, contextTokens: 32_000, image: true, audio: true,
    licence: 'Gemma Terms of Use', rank: 2,
  },
  {
    id: 'gemma-3n-e2b', name: 'Gemma 3n E2B', bundle: 'gemma-3n-E2B-it-int4.litertlm',
    bytes: 3_655_827_456, minRamGb: 8, contextTokens: 4_096, image: true, audio: true,
    licence: 'Gemma Terms of Use', rank: 3,
  },
  {
    id: 'gemma3-1b', name: 'Gemma 3 1B', bundle: 'gemma3-1b-it-int4.litertlm',
    bytes: 584_417_280, minRamGb: 6, contextTokens: 1_024, image: false, audio: false,
    licence: 'Gemma Terms of Use', rank: 4,
  },
  {
    id: 'qwen2.5-1.5b', name: 'Qwen2.5 1.5B', bundle: 'Qwen2.5-1.5B-Instruct_multi-prefill-seq_q8_ekv4096.litertlm',
    bytes: 1_597_922_856, minRamGb: 6, contextTokens: 4_096, image: false, audio: false,
    licence: 'Apache-2.0', rank: 5,
  },
];

export const DEFAULT_MODEL_ID: LocalModelId = 'gemma-4-e2b';
export const RAG_MODES: { value: RagMode; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'No retrieval; the model answers from its own knowledge.' },
  { value: 'prefetch', label: 'Prefetch', hint: 'One search per turn, injected before the first token.' },
  { value: 'agentic', label: 'Agentic', hint: 'The model may call the search tools itself.' },
  { value: 'hybrid', label: 'Hybrid', hint: 'Prefetch plus tool calls when the first search is not enough.' },
];

export const CAG_MODES: { value: CagMode; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'No cached prefix; every turn starts cold.' },
  { value: 'spine', label: 'Spine', hint: 'AGENTS, CONTEXT, MEMORY, PLAN and hot — the stable repo rules.' },
  { value: 'session', label: 'Session', hint: 'Today’s hot, plan and memory — the live working state.' },
  { value: 'docs', label: 'Docs', hint: 'Docs and repo-map indexes plus the glossary.' },
  { value: 'profile', label: 'Profile', hint: 'Mission, intent and write discipline — who the workspace is for.' },
];

export const FUSION_MODES: { value: FusionMode; label: string; hint: string }[] = [
  { value: 'fused', label: 'Fused', hint: 'One answer written over both layers at once.' },
  { value: 'evidence', label: 'Evidence', hint: 'One answer, but every claim keeps its citation.' },
  { value: 'dual', label: 'Dual', hint: 'Two drafts (cache-only, search-only) merged into one answer.' },
];

export const RETRIEVAL_SCOPES: { value: RetrievalScope; label: string; hint: string }[] = [
  { value: 'context', label: 'Context', hint: 'Only the active repo and the files already in context.' },
  { value: 'repos', label: 'Repos', hint: 'Every configured repo root.' },
  { value: 'home', label: 'Home', hint: 'The whole vault and the repos: everything indexed.' },
];

export const RETRIEVAL_SOURCES: { value: RetrievalSource; label: string; hint: string }[] = [
  { value: 'repo', label: 'Repos', hint: 'Local literal search across the configured roots; works offline.' },
  { value: 'home', label: 'Home index', hint: 'The pgvector index: lexical, graph and semantic ranking.' },
  { value: 'device', label: 'Device', hint: 'On-device session index, when the client provides one.' },
];

export const RETRIEVAL_DEFAULTS: RetrievalConfig = {
  rag: 'off',
  cag: 'off',
  fusion: 'fused',
  scope: 'context',
  sources: ['repo'],
  budget: 4000,
  limit: 6,
};

export const LOCAL_AI_DEFAULTS: LocalAiConfig = {
  runtimeBaseUrl: '',
  modelId: '',
  workplaceContext: true,
  fullDeviceAccess: false,
  useGpu: true,
  contextBudget: 8000,
  retrieval: RETRIEVAL_DEFAULTS,
};

const GIB = 1024 ** 3;

export function modelById(id: string | null | undefined): LocalModel | undefined {
  return id ? LOCAL_MODELS.find(model => model.id === id) : undefined;
}

export function bytesToGib(bytes: number | null | undefined): number | null {
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 ? bytes / GIB : null;
}

export function formatBytes(bytes: number): string {
  const gib = bytesToGib(bytes);
  if (gib === null) return '—';
  if (gib < 1) return `${Math.round(bytes / 1024 ** 2)} MiB`;
  return `${gib < 10 ? gib.toFixed(2) : gib.toFixed(1)} GiB`;
}

export function modalityLabel(model: LocalModel): string {
  const parts = ['text'];
  if (model.image) parts.push('image');
  if (model.audio) parts.push('audio');
  return parts.join(' · ');
}

export function contextLabel(model: LocalModel): string {
  if (model.contextTokens <= 0) return '—';
  const k = model.contextTokens / 1000;
  const rounded = Math.round(k);
  return `${Math.abs(k - rounded) < 0.15 ? String(rounded) : k.toFixed(1)} K context`;
}

export function fitsDevice(model: LocalModel, ramGb: number | null): boolean | null {
  if (ramGb === null || !Number.isFinite(ramGb)) return null;
  return ramGb >= model.minRamGb;
}

export function recommendedModel(ramGb: number | null): LocalModel | undefined {
  if (ramGb === null) return undefined;
  return LOCAL_MODELS.filter(model => fitsDevice(model, ramGb) === true).sort((a, b) => a.rank - b.rank)[0];
}

export function normalizeLocalAi(value: unknown): LocalAiConfig {
  const input = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  // The mobile catalog mirrors LiteRT bundles; the desktop adapter may serve
  // different names, so keep any non-empty id and let the adapter resolve it.
  const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : '';
  return {
    runtimeBaseUrl: typeof input.runtimeBaseUrl === 'string' ? input.runtimeBaseUrl.trim() : '',
    modelId,
    workplaceContext: typeof input.workplaceContext === 'boolean' ? input.workplaceContext : LOCAL_AI_DEFAULTS.workplaceContext,
    fullDeviceAccess: typeof input.fullDeviceAccess === 'boolean' ? input.fullDeviceAccess : LOCAL_AI_DEFAULTS.fullDeviceAccess,
    useGpu: typeof input.useGpu === 'boolean' ? input.useGpu : LOCAL_AI_DEFAULTS.useGpu,
    contextBudget: typeof input.contextBudget === 'number' && Number.isFinite(input.contextBudget)
      ? Math.max(1024, Math.min(131_072, Math.round(input.contextBudget)))
      : LOCAL_AI_DEFAULTS.contextBudget,
    retrieval: normalizeRetrieval(input.retrieval),
  };
}

const RAG_VALUES: RagMode[] = ['off', 'prefetch', 'agentic', 'hybrid'];
const CAG_VALUES: CagMode[] = ['off', 'spine', 'session', 'docs', 'profile'];
const FUSION_VALUES: FusionMode[] = ['fused', 'evidence', 'dual'];
const SCOPE_VALUES: RetrievalScope[] = ['context', 'repos', 'home'];
const SOURCE_VALUES: RetrievalSource[] = ['repo', 'home', 'device'];

function pick<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  return typeof value === 'string' && (allowed as string[]).includes(value) ? (value as T) : fallback;
}

export function normalizeRetrieval(value: unknown): RetrievalConfig {
  const input = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const sources = Array.isArray(input.sources)
    ? input.sources.filter((item): item is RetrievalSource =>
        typeof item === 'string' && (SOURCE_VALUES as string[]).includes(item))
    : [];
  const budget = typeof input.budget === 'number' && Number.isFinite(input.budget)
    ? Math.max(1024, Math.min(131_072, Math.round(input.budget)))
    : RETRIEVAL_DEFAULTS.budget;
  const limit = typeof input.limit === 'number' && Number.isFinite(input.limit)
    ? Math.max(1, Math.min(20, Math.round(input.limit)))
    : RETRIEVAL_DEFAULTS.limit;
  return {
    rag: pick(input.rag, RAG_VALUES, RETRIEVAL_DEFAULTS.rag),
    cag: pick(input.cag, CAG_VALUES, RETRIEVAL_DEFAULTS.cag),
    fusion: pick(input.fusion, FUSION_VALUES, RETRIEVAL_DEFAULTS.fusion),
    scope: pick(input.scope, SCOPE_VALUES, RETRIEVAL_DEFAULTS.scope),
    sources: sources.length > 0 ? sources : [...RETRIEVAL_DEFAULTS.sources],
    budget,
    limit,
  };
}

export interface LocalAiRuntimeStatus {
  available: boolean;
  backend: string;
  device: string;
  loadedModelId: string | null;
  models: string[];
  tools: boolean;
  reason: string;
}

const UNAVAILABLE = (reason: string): LocalAiRuntimeStatus => ({
  available: false, backend: '—', device: '—', loadedModelId: null, models: [], tools: false, reason,
});

interface StatusPayload {
  ok: true;
  backend?: string;
  device?: string;
  loadedModelId?: string;
  models?: string[];
  tools?: boolean;
}

function isStatusPayload(value: unknown): value is StatusPayload {
  return !!value && typeof value === 'object' && (value as Record<string, unknown>).ok === true;
}

export interface ChatStreamHandlers {
  onText?: (chunk: string) => void;
  onStatus?: (status: string, tokens?: { output?: number }) => void;
  onTool?: (tool: { name: string; input?: unknown }) => void;
  /** Which layers were actually used for this turn. */
  onContext?: (context: { cag?: ContextPrefixPayload; rag?: unknown[] }) => void;
  /** A degraded path (bridge down, fusion refused) with a plain reason. */
  onNotice?: (notice: { kind: string; detail: string }) => void;
  /** Both drafts of a dual-fusion turn, kept for the collapsed Merge block. */
  onDrafts?: (drafts: { cag: string; rag: string }) => void;
}

export interface ChatStreamOptions {
  signal?: AbortSignal;
  retrieval?: RetrievalConfig;
  repo?: string;
}

export interface ContextPrefixPayload {
  text: string;
  files: string[];
  tokens: number;
  repo: string;
  mode: string;
  budget: number;
  manifest: string;
}

/** The daemon's scope list, widest last, so one select drives both layers. */
export function scopePath(scope: RetrievalScope): RetrievalScope[] {
  switch (scope) {
    case 'home':
      return ['home', 'repos', 'context'];
    case 'repos':
      return ['repos', 'context'];
    default:
      return ['context'];
  }
}

/** contextPayload is the body the daemon reads; keep field names in sync. */
export function contextPayload(config: RetrievalConfig, repo?: string): Record<string, unknown> {
  return {
    ...(repo ? { repo } : {}),
    rag: config.rag,
    cag: config.cag,
    fusion: config.fusion,
    scope: scopePath(config.scope),
    sources: config.sources,
    budget: config.budget,
    limit: config.limit,
  };
}

export class LocalAiUnavailableError extends Error {}

/** Prefer an explicit adapter URL; otherwise use the daemon's /local-ai seam. */
export function resolveLocalAiConfig(localAi: LocalAiConfig, daemon: DaemonConfig): LocalAiConfig {
  if (localAi.runtimeBaseUrl.trim()) return localAi;
  const base = daemon.enabled ? daemon.baseUrl.trim().replace(/\/+$/, '') : '';
  return base ? { ...localAi, runtimeBaseUrl: `${base}/local-ai` } : localAi;
}

/**
 * Optional desktop adapter contract:
 *   GET  <base>/status
 *   POST <base>/models/download   { modelId }
 *   POST <base>/models/load       { modelId, useGpu }
 *   POST <base>/self-test         { modelId }
 *   DEL  <base>/models/<modelId>
 * The adapter is external to rls-ui; an empty runtimeBaseUrl keeps every
 * action disabled rather than faking a local model.
 */
export function createLocalAiClient(
  config: LocalAiConfig,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
) {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 1200;
  const base = config.runtimeBaseUrl.trim().replace(/\/+$/, '');
  const endpoint = (path: string) => (base ? `${base}${path}` : '');

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    const url = endpoint(path);
    if (!url) throw new LocalAiUnavailableError('No desktop Local AI runtime is configured.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(url, { ...init, signal: controller.signal });
      if (!response.ok) throw new LocalAiUnavailableError(`Runtime returned HTTP ${response.status}.`);
      return response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    configured: base.length > 0,
    async probe(): Promise<LocalAiRuntimeStatus> {
      if (!base) return UNAVAILABLE('No desktop Local AI runtime is configured. Set an adapter URL in Settings.');
      try {
        const payload = await request('/status');
        if (!isStatusPayload(payload)) return UNAVAILABLE('Runtime status was not recognized.');
        return {
          available: true,
          backend: typeof payload.backend === 'string' ? payload.backend : 'adapter',
          device: typeof payload.device === 'string' ? payload.device : 'desktop',
          loadedModelId: typeof payload.loadedModelId === 'string' ? payload.loadedModelId : null,
          models: Array.isArray(payload.models)
            ? payload.models.filter((model): model is string => typeof model === 'string' && model.length > 0)
            : [],
          tools: payload.tools === true,
          reason: '',
        };
      } catch (error) {
        return UNAVAILABLE(error instanceof Error ? error.message : String(error));
      }
    },
    download(modelId: string) {
      return request('/models/download', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelId }) });
    },
    load(modelId: string, useGpu: boolean) {
      return request('/models/load', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelId, useGpu }) });
    },
    remove(modelId: string) {
      return request(`/models/${encodeURIComponent(modelId)}`, { method: 'DELETE' });
    },
    selfTest(modelId: string) {
      return request('/self-test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelId }) });
    },
    chat(modelId: string, text: string) {
      return request('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelId, text }) });
    },
    async chatStream(
      modelId: string,
      text: string,
      handlers: ChatStreamHandlers,
      options?: ChatStreamOptions,
    ): Promise<void> {
      const url = endpoint('/chat/stream');
      if (!url) throw new LocalAiUnavailableError('No desktop Local AI runtime is configured.');
      const body: Record<string, unknown> = { modelId, text };
      if (options?.retrieval) {
        body.context = contextPayload(options.retrieval, options.repo);
      }
      const response = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: options?.signal,
      });
      if (!response.ok || !response.body) {
        throw new LocalAiUnavailableError(`Runtime returned HTTP ${response.status}.`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const event = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of event.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (!data || data === '[DONE]') continue;
            try {
              const parsed: unknown = JSON.parse(data);
              if (!parsed || typeof parsed !== 'object') continue;
              const frame = parsed as Record<string, unknown>;
              if (typeof frame.text === 'string') handlers.onText?.(frame.text);
              if (typeof frame.status === 'string') {
                const tokens = frame.tokens && typeof frame.tokens === 'object'
                  ? frame.tokens as { output?: number }
                  : undefined;
                handlers.onStatus?.(frame.status, tokens);
              }
              if (frame.tool && typeof frame.tool === 'object') {
                const tool = frame.tool as Record<string, unknown>;
                if (typeof tool.name === 'string') {
                  handlers.onTool?.({ name: tool.name, input: tool.input });
                }
              }
              if (frame.context && typeof frame.context === 'object') {
                const context = frame.context as Record<string, unknown>;
                const cag = context.cag && typeof context.cag === 'object'
                  ? context.cag as ContextPrefixPayload
                  : undefined;
                const rag = Array.isArray(context.rag) ? context.rag : undefined;
                handlers.onContext?.({ ...(cag ? { cag } : {}), ...(rag ? { rag } : {}) });
              }
              if (frame.notice && typeof frame.notice === 'object') {
                const notice = frame.notice as Record<string, unknown>;
                if (typeof notice.kind === 'string' && typeof notice.detail === 'string') {
                  handlers.onNotice?.({ kind: notice.kind, detail: notice.detail });
                }
              }
              if (frame.drafts && typeof frame.drafts === 'object') {
                const drafts = frame.drafts as Record<string, unknown>;
                if (typeof drafts.cag === 'string' && typeof drafts.rag === 'string') {
                  handlers.onDrafts?.({ cag: drafts.cag, rag: drafts.rag });
                }
              }
            } catch {
              // Ignore a malformed frame; the stream stays usable.
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    },
  };
}
