import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export type PermissionDecision = 'once' | 'always' | 'reject';

export interface OpenCodeEvent {
  type: string;
  data: Record<string, unknown>;
}

export interface OpenCodeStatus {
  live: boolean;
  sessionID: string | null;
  lastDecision: string | null;
  /** Dedicated web UI origin when the daemon advertises opencode-ui. */
  uiUrl?: string;
}

export interface OpenCodeSessionSummary {
  id: string;
  title: string;
  parentID?: string;
  directory?: string;
  updatedAt: number;
}

export interface OpenCodeModelOption {
  providerID: string;
  providerName: string;
  modelID: string;
  modelName: string;
  variants: string[];
}

export interface OpenCodeAgentOption {
  name: string;
  description?: string;
  mode?: string;
  model?: { providerID: string; modelID: string };
}

export interface OpenCodeCommandOption {
  name: string;
  description?: string;
}

export interface OpenCodeCatalog {
  agents: OpenCodeAgentOption[];
  commands: OpenCodeCommandOption[];
  models: OpenCodeModelOption[];
  defaultModel: { providerID: string; modelID: string } | null;
}

export interface OpenCodePromptOptions {
  model?: { providerID: string; modelID: string };
  agent?: string;
  variant?: string;
  files?: Array<{ mime: string; url: string; filename?: string }>;
}

export type OpenCodePart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool'; tool: string; title?: string; status?: string; input?: unknown; output?: string; error?: string }
  | { type: 'file'; mime: string; url: string; filename?: string };

export interface OpenCodeMessage {
  id: string;
  role: 'user' | 'assistant';
  createdAt: number;
  parts: OpenCodePart[];
  model?: string;
  agent?: string;
  tokens?: { input?: number; output?: number; reasoning?: number };
  cost?: number;
}

export interface OpenCodeProvider {
  readonly live: boolean;
  ensureSession(cwd: string): Promise<string | null>;
  selectSession(sessionID: string, cwd?: string | null): void;
  listSessions(): Promise<OpenCodeSessionSummary[]>;
  listMessages(sessionID: string): Promise<OpenCodeMessage[]>;
  catalog(): Promise<OpenCodeCatalog>;
  prompt(sessionID: string, text: string, options?: OpenCodePromptOptions): Promise<void>;
  command(sessionID: string, name: string, text: string): Promise<void>;
  subscribe(handler: (event: OpenCodeEvent) => void): () => void;
  replyPermission(sessionID: string, requestID: string, decision: PermissionDecision): Promise<boolean>;
  replyQuestion(sessionID: string, requestID: string, answers: string[][]): Promise<boolean>;
  rejectQuestion(sessionID: string, requestID: string): Promise<boolean>;
  status(): OpenCodeStatus;
}

interface EventSourceLike {
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
  close(): void;
}

export interface OpenCodeProviderOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  eventSource?: (url: string) => EventSourceLike;
}

const DEFAULT_TIMEOUT_MS = 2000;
const STREAM_TYPES = [
  'session.text.started', 'session.text.delta', 'session.text.ended',
  'permission.asked', 'permission.replied', 'filesystem.changed', 'session.idle',
  'session.status', 'session.error', 'message.updated', 'message.part.updated',
  'question.asked', 'question.replied', 'question.rejected',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

function parseEvent(raw: string): OpenCodeEvent | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.data)) return null;
    return { type: value.type, data: value.data };
  } catch {
    return null;
  }
}

/**
 * Assembles out-of-order text deltas per assistant message. Parts are keyed by
 * (assistantMessageID, ordinal), so a later turn does not erase an earlier one
 * and the final `text` part replaces only its own message.
 */
export class OpenCodeStreamAssembler {
  private parts = new Map<string, Map<number, string>>();
  private activeMessageID: string | null = null;

  reset(): void {
    this.parts.clear();
    this.activeMessageID = null;
  }

  push(event: OpenCodeEvent): string | null {
    const data = event.data;
    const id = typeof data.assistantMessageID === 'string' && data.assistantMessageID
      ? data.assistantMessageID : '';
    if (event.type === 'session.text.started') {
      this.activeMessageID = id || null;
      return id ? this.textFor(id) : '';
    }
    if (this.activeMessageID && id !== this.activeMessageID) return null;
    if (event.type === 'session.text.delta' && id) {
      const parts = this.parts.get(id) || new Map<number, string>();
      const ordinal = typeof data.ordinal === 'number' ? data.ordinal : 0;
      parts.set(ordinal, typeof data.delta === 'string' ? data.delta : '');
      this.parts.set(id, parts);
      return this.textFor(id);
    }
    if (event.type === 'session.text.ended' && id) {
      // v2.3.2 sends ended per (assistantMessageID, ordinal); replace only that part.
      const parts = this.parts.get(id) || new Map<number, string>();
      const ordinal = typeof data.ordinal === 'number' ? data.ordinal : 0;
      if (typeof data.text === 'string') parts.set(ordinal, data.text);
      this.parts.set(id, parts);
      return this.textFor(id);
    }
    return null;
  }

  text(messageID?: string): string {
    const id = messageID || this.activeMessageID;
    return id ? this.textFor(id) : '';
  }

  private textFor(id: string): string {
    const parts = this.parts.get(id);
    if (!parts) return '';
    return [...parts.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, delta]) => delta)
      .join('');
  }
}

/** Offline behaviour: no network, no session, no stream. */
export function createSimulatedOpenCodeProvider(): OpenCodeProvider {
  return {
    live: false,
    async ensureSession() { return null; },
    selectSession() { /* offline pane keeps no live session */ },
    async listSessions() { return []; },
    async listMessages() { return []; },
    async catalog() { return { agents: [], commands: [], models: [], defaultModel: null }; },
    async prompt() { /* the pane keeps its canned replies */ },
    async command() { /* no live server */ },
    subscribe() { return () => {}; },
    async replyPermission() { return false; },
    async replyQuestion() { return false; },
    async rejectQuestion() { return false; },
    status: () => ({ live: false, sessionID: null, lastDecision: null }),
  };
}

/** Live REST + SSE provider routed through the optional daemon's /opencode proxy. */
export function createLiveOpenCodeProvider(baseUrl: string, options: OpenCodeProviderOptions = {}, uiUrl = ''): OpenCodeProvider {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const origin = baseUrl.trim().replace(/\/+$/, '');
  const api = `${origin}/opencode/api`;
  let sessionID: string | null = null;
  let sessionCwd: string | null = null;
  let pendingSession: Promise<string> | null = null;
  let pendingCwd: string | null = null;
  let lastDecision: string | null = null;

  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(`${api}${path}`, { ...init, signal: controller.signal });
      if (!response.ok) throw new Error(`opencode responded ${response.status}`);
      if (response.status === 204) return null;
      return await response.json() as unknown;
    } finally {
      clearTimeout(timer);
    }
  };
  const get = (path: string): Promise<unknown> => request(path);
  const post = (path: string, body: unknown): Promise<unknown> =>
    request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const dataArray = (payload: unknown): unknown[] => {
    if (Array.isArray(payload)) return payload;
    if (isRecord(payload) && Array.isArray(payload.data)) return payload.data;
    return [];
  };

  return {
    live: true,
    async ensureSession(cwd) {
      if (sessionID && sessionCwd === cwd) return sessionID;
      if (pendingSession && pendingCwd === cwd) return pendingSession;
      // A repo switch and a prompt can race; finish the older request before
      // replacing it so the reported session always matches the one in use.
      if (pendingSession) {
        try { await pendingSession; } catch { /* a failed request must not block a new one */ }
      }
      if (sessionID && sessionCwd === cwd) return sessionID;
      const promise = (async () => {
        const payload = await post('/session', { title: 'rls-ui', location: { directory: cwd } });
        const id = isRecord(payload) && isRecord(payload.data) && typeof payload.data.id === 'string'
          ? payload.data.id : '';
        if (!id) throw new Error('opencode session response missing id');
        sessionID = id;
        sessionCwd = cwd;
        return id;
      })();
      pendingSession = promise;
      pendingCwd = cwd;
      try {
        return await promise;
      } finally {
        if (pendingSession === promise) {
          pendingSession = null;
          pendingCwd = null;
        }
      }
    },
    selectSession(id, cwd) {
      sessionID = id;
      sessionCwd = cwd ?? null;
    },
    async listSessions() {
      const payload = await get('/session?limit=50&order=desc');
      return dataArray(payload).map((raw): OpenCodeSessionSummary | null => {
        if (!isRecord(raw) || typeof raw.id !== 'string') return null;
        const time = isRecord(raw.time) ? raw.time : {};
        const location = isRecord(raw.location) ? raw.location : {};
        return {
          id: raw.id,
          title: typeof raw.title === 'string' && raw.title ? raw.title : raw.id,
          ...(typeof raw.parentID === 'string' ? { parentID: raw.parentID } : {}),
          ...(typeof raw.directory === 'string'
            ? { directory: raw.directory }
            : typeof location.directory === 'string' ? { directory: location.directory } : {}),
          updatedAt: typeof time.updated === 'number' ? time.updated
            : typeof time.created === 'number' ? time.created : 0,
        };
      }).filter((item): item is OpenCodeSessionSummary => item !== null);
    },
    async listMessages(id) {
      const payload = await get(`/session/${encodeURIComponent(id)}/message?order=desc&limit=50`);
      const raw = dataArray(payload).slice().reverse();
      return raw.map((message): OpenCodeMessage | null => {
        if (!isRecord(message) || typeof message.id !== 'string') return null;
        const role = message.role === 'user' || message.type === 'user' ? 'user' : 'assistant';
        const parts: OpenCodePart[] = [];
        if (typeof message.text === 'string' && message.text) parts.push({ type: 'text', text: message.text });
        const content = Array.isArray(message.content) ? message.content
          : Array.isArray(message.parts) ? message.parts : [];
        for (const part of content) {
          if (!isRecord(part)) continue;
          if ((part.type === 'text' || part.type === 'reasoning') && typeof part.text === 'string') {
            parts.push({ type: part.type, text: part.text });
          } else if (part.type === 'tool') {
            const state = isRecord(part.state) ? part.state : {};
            const output = Array.isArray(state.content)
              ? state.content.map(item => isRecord(item) && typeof item.text === 'string' ? item.text : '').filter(Boolean).join('\n')
              : typeof state.output === 'string' ? state.output : undefined;
            parts.push({
              type: 'tool',
              tool: typeof part.name === 'string' ? part.name : typeof part.tool === 'string' ? part.tool : 'tool',
              ...(typeof state.title === 'string' ? { title: state.title } : {}),
              ...(typeof state.status === 'string' ? { status: state.status } : {}),
              ...(state.input !== undefined ? { input: state.input } : {}),
              ...(output ? { output } : {}),
              ...(isRecord(state.error) && typeof state.error.message === 'string'
                ? { error: state.error.message } : {}),
            });
          }
        }
        const time = isRecord(message.time) ? message.time : {};
        const tokens = isRecord(message.tokens) ? message.tokens : null;
        const model = typeof message.model === 'string' ? message.model
          : isRecord(message.model) && typeof message.model.id === 'string' ? message.model.id : undefined;
        return {
          id: message.id,
          role,
          createdAt: typeof time.created === 'number' ? time.created : 0,
          parts,
          ...(model ? { model } : {}),
          ...(typeof message.agent === 'string' ? { agent: message.agent } : {}),
          ...(tokens ? {
            tokens: {
              ...(typeof tokens.input === 'number' ? { input: tokens.input } : {}),
              ...(typeof tokens.output === 'number' ? { output: tokens.output } : {}),
              ...(typeof tokens.reasoning === 'number' ? { reasoning: tokens.reasoning } : {}),
            },
          } : {}),
          ...(typeof message.cost === 'number' ? { cost: message.cost } : {}),
        };
      }).filter((item): item is OpenCodeMessage => item !== null);
    },
    async catalog() {
      const [agentsRaw, commandsRaw, providersRaw, modelsRaw, defaultRaw] = await Promise.all([
        get('/agent').catch(() => null),
        get('/command').catch(() => null),
        get('/provider').catch(() => null),
        get('/model').catch(() => null),
        get('/model/default').catch(() => null),
      ]);
      const agents = dataArray(agentsRaw).filter(isRecord).filter(agent => agent.hidden !== true).map(agent => ({
        name: typeof agent.name === 'string' ? agent.name : '',
        ...(typeof agent.description === 'string' ? { description: agent.description } : {}),
        ...(typeof agent.mode === 'string' ? { mode: agent.mode } : {}),
        ...(isRecord(agent.model) && typeof agent.model.providerID === 'string' && typeof agent.model.modelID === 'string'
          ? { model: { providerID: agent.model.providerID, modelID: agent.model.modelID } }
          : {}),
      })).filter(agent => agent.name);
      const commands = dataArray(commandsRaw).filter(isRecord).map(command => ({
        name: typeof command.name === 'string' ? command.name : '',
        ...(typeof command.description === 'string' ? { description: command.description } : {}),
      })).filter(command => command.name);

      const models: OpenCodeModelOption[] = [];
      const seen = new Set<string>();
      const addModel = (providerID: string, providerName: string, modelID: string, modelName: string, variants: unknown) => {
        const key = `${providerID}/${modelID}`;
        if (!providerID || !modelID || seen.has(key)) return;
        seen.add(key);
        const variantIds = Array.isArray(variants)
          ? variants.map(item => isRecord(item) && typeof item.id === 'string' ? item.id : '').filter(Boolean)
          : isRecord(variants) ? Object.keys(variants) : [];
        models.push({ providerID, providerName, modelID, modelName, variants: variantIds });
      };
      for (const provider of dataArray(providersRaw).filter(isRecord)) {
        const providerID = typeof provider.id === 'string' ? provider.id : '';
        const providerName = typeof provider.name === 'string' ? provider.name : providerID;
        const providerModels = Array.isArray(provider.models) ? provider.models
          : isRecord(provider.models) ? Object.values(provider.models) : [];
        for (const model of providerModels) {
          if (!isRecord(model)) continue;
          addModel(providerID, providerName,
            typeof model.id === 'string' ? model.id : '',
            typeof model.name === 'string' ? model.name : '',
            model.variants);
        }
      }
      for (const model of dataArray(modelsRaw).filter(isRecord)) {
        const providerID = typeof model.providerID === 'string' ? model.providerID
          : isRecord(model.provider) && typeof model.provider.id === 'string' ? model.provider.id : '';
        const providerName = typeof model.providerName === 'string' ? model.providerName : providerID;
        addModel(providerID, providerName,
          typeof model.id === 'string' ? model.id : '',
          typeof model.name === 'string' ? model.name : '',
          model.variants);
      }
      const defaultModel = isRecord(defaultRaw) && typeof defaultRaw.providerID === 'string'
        ? {
            providerID: defaultRaw.providerID,
            modelID: typeof defaultRaw.id === 'string' ? defaultRaw.id
              : typeof defaultRaw.modelID === 'string' ? defaultRaw.modelID : '',
          }
        : null;
      return {
        agents,
        commands,
        models,
        defaultModel: defaultModel && defaultModel.modelID ? defaultModel : null,
      };
    },
    async prompt(id, text, options) {
      if (options?.model) {
        await post(`/session/${encodeURIComponent(id)}/model`, {
          model: {
            id: options.model.modelID,
            providerID: options.model.providerID,
            ...(options.variant ? { variant: options.variant } : {}),
          },
        });
      }
      if (options?.agent) {
        await post(`/session/${encodeURIComponent(id)}/agent`, { agent: options.agent });
      }
      const files = (options?.files ?? []).map(file => ({
        uri: file.url,
        ...(file.filename ? { name: file.filename } : {}),
      }));
      await post(`/session/${encodeURIComponent(id)}/prompt`, { text, files });
    },
    async command(id, name, text) {
      await post(`/session/${encodeURIComponent(id)}/command`, { name, text, files: [] });
    },
    subscribe(handler) {
      const create = options.eventSource ?? ((url: string) => new EventSource(url) as EventSourceLike);
      const source = create(`${api}/event`);
      const onMessage = (event: { data: string }) => {
        const parsed = parseEvent(event.data);
        if (parsed) handler(parsed);
      };
      source.addEventListener('message', onMessage);
      STREAM_TYPES.forEach(type => source.addEventListener(type, onMessage));
      return () => source.close();
    },
    async replyPermission(id, requestID, decision) {
      await post(`/session/${encodeURIComponent(id)}/permission/${encodeURIComponent(requestID)}/reply`, { decision });
      lastDecision = decision;
      return true;
    },
    async replyQuestion(id, requestID, answers) {
      try {
        await post(`/session/${encodeURIComponent(id)}/form/${encodeURIComponent(requestID)}/reply`, { answer: answers });
      } catch {
        await post(`/question/${encodeURIComponent(requestID)}/reply`, { answers });
      }
      return true;
    },
    async rejectQuestion(id, requestID) {
      try {
        await request(`/session/${encodeURIComponent(id)}/form/${encodeURIComponent(requestID)}`, { method: 'DELETE' });
      } catch {
        await post(`/question/${encodeURIComponent(requestID)}/reject`, {});
      }
      return true;
    },
    status: () => ({ live: true, sessionID, lastDecision, uiUrl }),
  };
}

/** Local pages frame the loopback proxy; anything else uses the public origin. */
export function resolveUiUrl(
  status: { opencodeUiUrl?: string; opencodeUiPublicUrl?: string },
  hostname = typeof location !== 'undefined' ? location.hostname : '127.0.0.1',
): string {
  const loopback = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
  if (!loopback && status.opencodeUiPublicUrl) return status.opencodeUiPublicUrl;
  return status.opencodeUiUrl || '';
}

export function createOpenCodeProvider(config: DaemonConfig | null | undefined, daemon: DaemonClient, options: OpenCodeProviderOptions = {}): OpenCodeProvider {
  const status = daemon.status();
  const baseUrl = typeof config?.baseUrl === 'string' ? config.baseUrl.trim().replace(/\/+$/, '') : '';
  if (!status.available || !status.capabilities.includes('opencode') || !baseUrl) {
    return createSimulatedOpenCodeProvider();
  }
  const uiUrl = status.capabilities.includes('opencode-ui') ? resolveUiUrl(status) : '';
  return createLiveOpenCodeProvider(baseUrl, options, uiUrl);
}

let provider: OpenCodeProvider = createSimulatedOpenCodeProvider();
export const getOpenCodeProvider = (): OpenCodeProvider => provider;

const listeners = new Set<(event: OpenCodeEvent) => void>();
let activeSubscription: (() => void) | null = null;

function resubscribe(): void {
  activeSubscription?.();
  activeSubscription = listeners.size
    ? provider.subscribe(event => { listeners.forEach(listener => listener(event)); })
    : null;
}

/** Follows the active provider, so a late daemon probe still reaches mounted panes. */
export function subscribeOpenCode(handler: (event: OpenCodeEvent) => void): () => void {
  listeners.add(handler);
  resubscribe();
  return () => {
    listeners.delete(handler);
    resubscribe();
  };
}

export function setOpenCodeProvider(value: OpenCodeProvider): void {
  provider = value;
  resubscribe();
}
