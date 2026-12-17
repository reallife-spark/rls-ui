import { currentConfig, setLocalAiOverride } from '../persistence.ts';
import { searchContext } from '../data/retrieval-client.ts';
import {
  CAG_MODES, FUSION_MODES, LOCAL_MODELS, RAG_MODES, RETRIEVAL_SCOPES, RETRIEVAL_SOURCES,
  createLocalAiClient, contextLabel, formatBytes, modalityLabel, modelById, resolveLocalAiConfig,
  type ContextPrefixPayload, type LocalAiRuntimeStatus,
} from '../data/local-ai.ts';
import { state } from '../state.ts';
import type { RetrievalConfig, ViewContext } from '../types.ts';

type Tab = 'models' | 'conversations' | 'chat' | 'context';

interface LocalMessage { role: 'user' | 'assistant'; text: string }
interface LocalConversation { id: string; title: string; modelId: string; updatedAt: string; messages: LocalMessage[] }

const STORE_KEY = 'rls-ui:local-ai:conversations';

function esc(value: string): string {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char] as string));
}

function loadConversations(): LocalConversation[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed as LocalConversation[] : [];
  } catch {
    return [];
  }
}

function saveConversations(conversations: LocalConversation[]): void {
  localStorage.setItem(STORE_KEY, JSON.stringify(conversations));
}

function newConversationId(): string {
  return `local-${Date.now().toString(36)}`;
}

function statusPill(runtime: LocalAiRuntimeStatus): string {
  return runtime.available
    ? `<span class="px-1.5 py-0.5 rounded border border-gh-green/40 bg-gh-green/10 text-gh-green text-[10px]">● ${esc(runtime.backend)}</span>`
    : `<span class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-gh-muted text-[10px]">○ unavailable</span>`;
}

/**
 * Desktop parity for the mobile "Local AI" tab: Models, Conversations, Chat
 * and Context. The phone runs LiteRT on device; the desktop delegates to an
 * optional adapter and keeps every action honest when no adapter is present.
 */
export function createLocalAi(_ctx: ViewContext): HTMLElement {
  const element = document.createElement('section');
  element.id = 'view-local-ai';
  element.dataset.view = 'local-ai';
  element.className = 'w-full h-full flex flex-col min-h-0 bg-gh-bg text-gh-text';

  let tab: Tab = 'models';
  let activeConversationId: string | null = null;
  let runtime: LocalAiRuntimeStatus = {
    available: false, backend: '—', device: '—', loadedModelId: null, models: [], tools: false,
    reason: 'Checking the desktop adapter…',
  };
  let streaming = false;
  let streamingText = '';
  let streamingStatus = '';
  let streamingTools: Array<{ name: string; input?: unknown }> = [];
  let streamingCache: ContextPrefixPayload | null = null;
  let streamingHits = 0;
  let streamingNotice = '';
  let streamingDrafts: { cag: string; rag: string } | null = null;
  let streamAbort: AbortController | null = null;

  const render = (): void => {
    const config = currentConfig();
    const localAi = config.localAi;
    const conversations = loadConversations();
    const active = conversations.find(item => item.id === activeConversationId) ?? conversations[0] ?? null;
    if (active) activeConversationId = active.id;
    const resolvedLocalAi = resolveLocalAiConfig(localAi, config.daemon);
    const client = createLocalAiClient(resolvedLocalAi);

    const tabs: Array<[Tab, string]> = [
      ['models', 'Models'], ['conversations', 'Conversations'], ['chat', 'Chat'], ['context', 'Context'],
    ];

    const modelsTab = (): string => {
      const discovered = runtime.available && runtime.models.length > 0;
      const rows = discovered
        ? runtime.models.map(name => ({
            id: name, name, detail: 'Discovered from the adapter', meta: 'Served by the desktop adapter',
          }))
        : LOCAL_MODELS.map(model => ({
            id: model.id, name: model.name,
            detail: `${formatBytes(model.bytes)} · ${modalityLabel(model)} · ${contextLabel(model)} · ${model.licence}`,
            meta: `min ${model.minRamGb} GB RAM`,
          }));
      return `<div class="space-y-3">
        <div class="rounded-md border border-gh-border bg-gh-panel/40 p-2.5 text-[10px] text-gh-muted">
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold text-gh-text">Desktop runtime</span>
            <span class="font-mono">${esc(resolvedLocalAi.runtimeBaseUrl || 'no adapter URL')}</span>
          </div>
          <div class="mt-1">${runtime.available
            ? `Connected to <span class="text-gh-text">${esc(runtime.backend)}</span> on <span class="text-gh-text">${esc(runtime.device)}</span>${runtime.loadedModelId ? ` · loaded ${esc(runtime.loadedModelId)}` : ''}${runtime.tools ? ' · tools on' : ' · tools off'}.`
            : `Unavailable: ${esc(runtime.reason)}`}</div>
          <div class="mt-1 text-[9px]">${discovered
            ? `${runtime.models.length} model(s) discovered from the adapter. Selecting one sends its id to the adapter.`
            : 'The mobile app runs a LiteRT bundle on the phone. On desktop, set an adapter URL in Settings → Local AI; without it, actions below stay disabled rather than faking a local model.'}</div>
        </div>
        <div>
          <div class="text-[10px] uppercase tracking-wider text-gh-muted mb-1.5">Models</div>
          <div class="space-y-1.5">
            ${rows.map(model => {
              const selectedModel = localAi.modelId === model.id;
              return `<label class="flex items-start gap-2 rounded-md border ${selectedModel ? 'border-gh-accent bg-gh-accent/5' : 'border-gh-border bg-gh-panel/30'} p-2 cursor-pointer">
                <input type="radio" name="local-ai-model" value="${esc(model.id)}" ${selectedModel ? 'checked' : ''} class="accent-gh-accent mt-0.5">
                <span class="min-w-0">
                  <span class="block text-[11px] font-semibold text-gh-text">${esc(model.name)}</span>
                  <span class="block text-[10px] text-gh-muted">${esc(model.detail)}</span>
                  <span class="block text-[9px] text-gh-muted">${esc(model.meta)}</span>
                </span>
              </label>`;
            }).join('')}
          </div>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button type="button" data-action="download" ${runtime.available && localAi.modelId ? '' : 'disabled'} class="px-2 py-1 rounded border border-gh-border bg-gh-bg text-[10px] disabled:opacity-40">Download</button>
          <button type="button" data-action="load" ${runtime.available && localAi.modelId ? '' : 'disabled'} class="px-2 py-1 rounded border border-gh-border bg-gh-bg text-[10px] disabled:opacity-40">Load</button>
          <button type="button" data-action="test" ${runtime.available && localAi.modelId ? '' : 'disabled'} class="px-2 py-1 rounded border border-gh-border bg-gh-bg text-[10px] disabled:opacity-40">Self-test</button>
          <button type="button" data-action="delete" ${runtime.available && localAi.modelId ? '' : 'disabled'} class="px-2 py-1 rounded border border-gh-coral text-gh-coral bg-gh-bg text-[10px] disabled:opacity-40">Delete</button>
        </div>
        <div id="local-ai-action-status" class="text-[10px] text-gh-muted"></div>
      </div>`;
    };

    const conversationsTab = (): string => `<div class="space-y-2">
      <div class="flex items-center justify-between">
        <span class="text-[10px] uppercase tracking-wider text-gh-muted">Conversations</span>
        <button id="local-ai-new" type="button" class="px-2 py-0.5 rounded border border-gh-border bg-gh-bg text-[10px]">New</button>
      </div>
      ${conversations.length === 0
        ? '<p class="text-[10px] text-gh-muted">No desktop conversations yet. Chat is available when a Local AI adapter is configured; otherwise use the OpenCode pane.</p>'
        : `<div class="space-y-1">${conversations.map(item => `<div class="rounded border ${item.id === activeConversationId ? 'border-gh-accent' : 'border-gh-border'} bg-gh-bg px-2 py-1.5 flex items-center justify-between gap-2">
            <button type="button" data-conversation="${esc(item.id)}" class="text-left min-w-0">
              <span class="block text-[11px] text-gh-text truncate">${esc(item.title)}</span>
              <span class="block text-[9px] text-gh-muted">${esc(item.modelId || 'auto')} · ${esc(new Date(item.updatedAt).toLocaleString())}</span>
            </button>
            <button type="button" data-remove-conversation="${esc(item.id)}" class="px-1.5 py-0.5 rounded border border-gh-coral text-gh-coral text-[10px]">Delete</button>
          </div>`).join('')}</div>`}
    </div>`;

    const chatTab = (): string => {
      const messages = active?.messages ?? [];
      return `<div class="h-full flex flex-col min-h-0">
        <div class="text-[10px] text-gh-muted mb-2">${active ? esc(active.title) : 'New conversation'} · ${esc(localAi.modelId || 'auto')}</div>
        <div class="flex-1 min-h-0 overflow-y-auto space-y-1.5" id="local-ai-messages">
          ${messages.length === 0
            ? `<p class="text-[10px] text-gh-muted">${runtime.available
              ? 'Ask the local model about the active workspace.'
              : `Chat is unavailable: ${esc(runtime.reason)}`}</p>`
            : messages.map(message => `<div class="rounded border ${message.role === 'user' ? 'border-gh-purple/40 bg-gh-purple/10' : 'border-gh-border bg-gh-panel/40'} p-2 text-[11px] whitespace-pre-wrap">${esc(message.text)}</div>`).join('')}
          ${streaming ? `<div id="local-ai-stream" class="rounded border border-gh-border bg-gh-panel/40 p-2 text-[11px]">
            <div class="whitespace-pre-wrap">${esc(streamingText || '…')}</div>
            ${streamingStatus ? `<div class="text-[9px] text-gh-muted mt-1">status: ${esc(streamingStatus)}</div>` : ''}
            ${streamingTools.map(tool => `<div class="text-[9px] text-gh-accent mt-1">tool: ${esc(tool.name)}</div>`).join('')}
          </div>` : ''}
        </div>
        <div class="pt-2 flex gap-1.5">
          <textarea id="local-ai-prompt" rows="2" ${runtime.available && !streaming ? '' : 'disabled'} placeholder="${runtime.available ? 'Ask the local model…' : 'Configure a Local AI adapter first'}"
            class="flex-1 min-w-0 bg-gh-bg border border-gh-border rounded p-1.5 text-[11px] font-mono text-gh-text disabled:opacity-50"></textarea>
          <button id="local-ai-send" type="button" ${runtime.available && !streaming ? '' : 'disabled'} class="px-2.5 py-1 rounded bg-gh-purple text-gh-bg font-semibold text-[10px] disabled:opacity-40">Send</button>
          ${streaming ? '<button id="local-ai-stop" type="button" class="px-2.5 py-1 rounded border border-gh-coral text-gh-coral text-[10px]">Stop</button>' : ''}
        </div>
        <div id="local-ai-chat-status" class="text-[10px] text-gh-muted mt-1"></div>
      </div>`;
    };

    const retrievalRow = (label: string, control: string, hint?: string): string =>
      `<label class="flex items-center justify-between gap-2 text-[10px] text-gh-muted">
        <span>${label}${hint ? `<span class="block text-[9px]">${esc(hint)}</span>` : ''}</span>
        ${control}
      </label>`;
    const retrievalSelect = (id: string, options: Array<{ value: string; label: string }>, value: string): string =>
      `<select id="${id}" class="bg-gh-bg border border-gh-border rounded px-1 py-0.5 text-[10px] text-gh-text">${options
        .map(option => `<option value="${esc(option.value)}"${option.value === value ? ' selected' : ''}>${esc(option.label)}</option>`)
        .join('')}</select>`;

    const contextTab = (): string => {
      const retrieval = localAi.retrieval;
      const both = retrieval.rag !== 'off' && retrieval.cag !== 'off';
      return `<div class="space-y-2">
      <div class="rounded border border-gh-border bg-gh-panel/30 p-2 text-[10px]">
        <div class="flex justify-between gap-2"><span class="text-gh-muted">Active repo</span><span class="text-gh-text font-mono">${esc(state.repo)}</span></div>
        <div class="flex justify-between gap-2"><span class="text-gh-muted">Focused file</span><span class="text-gh-text font-mono truncate">${esc(state.focusPath || state.focusFile || 'none')}</span></div>
        <div class="flex justify-between gap-2"><span class="text-gh-muted">Context budget</span><span class="text-gh-text font-mono">${localAi.contextBudget.toLocaleString()} tokens</span></div>
      </div>
      <label class="flex items-center justify-between gap-2 text-[10px] text-gh-muted">
        <span>Workplace context</span>
        <input id="local-ai-context" type="checkbox" ${localAi.workplaceContext ? 'checked' : ''} class="accent-gh-accent">
      </label>
      <label class="flex items-center justify-between gap-2 text-[10px] text-gh-muted">
        <span>Full device access <span class="block text-[9px]">Desktop adaptation; adapter-dependent.</span></span>
        <input id="local-ai-device" type="checkbox" ${localAi.fullDeviceAccess ? 'checked' : ''} class="accent-gh-accent">
      </label>
      <label class="flex items-center justify-between gap-2 text-[10px] text-gh-muted">
        <span>Prefer GPU</span>
        <input id="local-ai-gpu" type="checkbox" ${localAi.useGpu ? 'checked' : ''} class="accent-gh-accent">
      </label>
      <div class="rounded border border-gh-border bg-gh-panel/30 p-2 space-y-1.5">
        <div class="text-[10px] uppercase tracking-wider text-gh-muted">Retrieval · RAG + CAG</div>
        ${retrievalRow('RAG', retrievalSelect('local-ai-rag', RAG_MODES, retrieval.rag),
          RAG_MODES.find(mode => mode.value === retrieval.rag)?.hint)}
        ${retrievalRow('CAG', retrievalSelect('local-ai-cag', CAG_MODES, retrieval.cag),
          CAG_MODES.find(mode => mode.value === retrieval.cag)?.hint)}
        ${retrievalRow('Fusion', retrievalSelect('local-ai-fusion', FUSION_MODES, retrieval.fusion),
          FUSION_MODES.find(mode => mode.value === retrieval.fusion)?.hint)}
        <div class="text-[9px] ${both ? 'text-gh-accent' : 'text-gh-muted'}">${both
          ? 'Both layers on: one melded answer.'
          : 'Turn both on to meld the two layers.'}</div>
        ${retrievalRow('Scope', retrievalSelect('local-ai-scope', RETRIEVAL_SCOPES, retrieval.scope),
          RETRIEVAL_SCOPES.find(scope => scope.value === retrieval.scope)?.hint)}
        <div class="text-[10px] text-gh-muted">Sources</div>
        ${RETRIEVAL_SOURCES.map(source => `<label class="flex items-center justify-between gap-2 text-[10px] text-gh-muted">
          <span>${esc(source.label)}<span class="block text-[9px]">${esc(source.hint)}</span></span>
          <input id="local-ai-source-${source.value}" type="checkbox" ${retrieval.sources.includes(source.value) ? 'checked' : ''} class="accent-gh-accent">
        </label>`).join('')}
      </div>
      <div>
        <div class="text-[10px] uppercase tracking-wider text-gh-muted mb-1">Test retrieval</div>
        <div class="flex gap-1.5">
          <input id="local-ai-probe" placeholder="query…" class="flex-1 min-w-0 bg-gh-bg border border-gh-border rounded p-1 text-[10px] font-mono text-gh-text">
          <button id="local-ai-probe-run" type="button" class="px-2 py-0.5 rounded border border-gh-border text-[10px] text-gh-muted hover:text-gh-text">Search</button>
        </div>
        <div id="local-ai-probe-status" class="text-[9px] text-gh-muted mt-1">Runs the current RAG settings against the daemon.</div>
      </div>
      <div>
        <div class="text-[10px] uppercase tracking-wider text-gh-muted mb-1">Configured roots</div>
        <div class="space-y-1">${(config.daemon.repos ?? []).map(repo => `<div class="flex justify-between gap-2 text-[10px] font-mono"><span class="text-gh-text">${esc(repo.label)}</span><span class="text-gh-muted truncate">${esc(repo.root)}</span></div>`).join('') || '<span class="text-gh-muted text-[10px]">No daemon roots configured.</span>'}</div>
      </div>
    </div>`;
    };

    element.innerHTML = `
      <div class="pane-header shrink-0">
        <div class="flex items-center gap-2">
          <span class="text-gh-accent font-semibold text-[11px] tracking-wider">LOCAL AI</span>
          <span id="local-ai-status-pill">${statusPill(runtime)}</span>
        </div>
        <div class="flex items-center gap-1.5">
          <button id="local-ai-refresh" type="button" class="px-2 py-0.5 rounded text-[10px] bg-gh-bg border border-gh-border text-gh-muted hover:text-gh-text">Refresh</button>
        </div>
      </div>
      <div id="local-ai-tabs" class="flex items-center gap-1 px-2 py-1 border-b border-gh-border bg-gh-panel/60 shrink-0">
        ${tabs.map(([id, label]) => `<button type="button" data-local-ai-tab="${id}" class="px-2 py-0.5 rounded text-[10px] border ${tab === id ? 'border-gh-accent text-gh-accent bg-gh-accent/10' : 'border-gh-border text-gh-muted hover:text-gh-text'}">${label}</button>`).join('')}
      </div>
      <div class="flex-1 min-h-0 overflow-y-auto p-3" id="local-ai-body">
        ${tab === 'models' ? modelsTab() : tab === 'conversations' ? conversationsTab() : tab === 'chat' ? chatTab() : contextTab()}
      </div>`;

    // Tab switching.
    element.querySelectorAll<HTMLElement>('[data-local-ai-tab]').forEach(button => {
      button.addEventListener('click', () => {
        tab = button.dataset.localAiTab as Tab;
        render();
      });
    });
    element.querySelector('#local-ai-refresh')!.addEventListener('click', () => void probe());

    if (tab === 'models') {
      const status = element.querySelector<HTMLElement>('#local-ai-action-status')!;
      element.querySelectorAll<HTMLInputElement>('input[name="local-ai-model"]').forEach(input => {
        input.addEventListener('change', () => {
          if (input.checked) {
            setLocalAiOverride({ modelId: input.value });
            render();
          }
        });
      });
      element.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(button => {
        button.addEventListener('click', async () => {
          const modelId = currentConfig().localAi.modelId;
          if (!modelId) {
            status.textContent = 'Select a model first.';
            return;
          }
          const modelName = modelById(modelId)?.name ?? modelId;
          try {
            if (button.dataset.action === 'download') await client.download(modelId);
            else if (button.dataset.action === 'load') await client.load(modelId, currentConfig().localAi.useGpu);
            else if (button.dataset.action === 'test') await client.selfTest(modelId);
            else if (button.dataset.action === 'delete') await client.remove(modelId);
            status.textContent = `${button.dataset.action} requested for ${modelName}.`;
          } catch (error) {
            status.textContent = error instanceof Error ? error.message : String(error);
          }
        });
      });
    }

    if (tab === 'conversations') {
      element.querySelector('#local-ai-new')?.addEventListener('click', () => {
        const conversation: LocalConversation = {
          id: newConversationId(),
          title: 'New conversation',
          modelId: currentConfig().localAi.modelId,
          updatedAt: new Date().toISOString(),
          messages: [],
        };
        saveConversations([conversation, ...loadConversations()]);
        activeConversationId = conversation.id;
        tab = 'chat';
        render();
      });
      element.querySelectorAll<HTMLElement>('[data-conversation]').forEach(button => {
        button.addEventListener('click', () => {
          activeConversationId = button.dataset.conversation!;
          tab = 'chat';
          render();
        });
      });
      element.querySelectorAll<HTMLElement>('[data-remove-conversation]').forEach(button => {
        button.addEventListener('click', () => {
          saveConversations(loadConversations().filter(item => item.id !== button.dataset.removeConversation));
          if (activeConversationId === button.dataset.removeConversation) activeConversationId = null;
          render();
        });
      });
    }

    if (tab === 'chat') {
      const setChatStatus = (value: string): void => {
        const node = element.querySelector<HTMLElement>('#local-ai-chat-status');
        if (node) node.textContent = value;
      };
      const send = async (): Promise<void> => {
        const prompt = element.querySelector<HTMLTextAreaElement>('#local-ai-prompt')!;
        const text = prompt.value.trim();
        if (!text || streaming) return;
        const modelId = currentConfig().localAi.modelId;
        if (!modelId) {
          setChatStatus('Select a model first.');
          return;
        }
        let conversation = loadConversations().find(item => item.id === activeConversationId);
        if (!conversation) {
          conversation = {
            id: newConversationId(), title: text.slice(0, 60), modelId,
            updatedAt: new Date().toISOString(), messages: [],
          };
          activeConversationId = conversation.id;
        }
        const current = conversation;
        current.messages.push({ role: 'user', text });
        current.title = current.messages[0].text.slice(0, 60);
        current.updatedAt = new Date().toISOString();
        saveConversations([current, ...loadConversations().filter(item => item.id !== current.id)]);
        streaming = true;
        streamingText = '';
        streamingStatus = '';
        streamingTools = [];
        streamingCache = null;
        streamingHits = 0;
        streamingNotice = '';
        streamingDrafts = null;
        render();
        const renderStream = (): void => {
          const stream = element.querySelector<HTMLElement>('#local-ai-stream');
          if (!stream) return;
          const layers = [
            streamingCache ? `cache: ${streamingCache.files.length} file(s) · ${streamingCache.tokens} tokens` : '',
            streamingHits ? `search: ${streamingHits} hit(s)` : '',
          ].filter(Boolean).join(' · ');
          stream.innerHTML = `<div class="whitespace-pre-wrap">${esc(streamingText || '…')}</div>` +
            (streamingStatus ? `<div class="text-[9px] text-gh-muted mt-1">status: ${esc(streamingStatus)}</div>` : '') +
            (layers ? `<div class="text-[9px] text-gh-accent mt-1">${esc(layers)}</div>` : '') +
            (streamingNotice ? `<div class="text-[9px] text-gh-coral mt-1">${esc(streamingNotice)}</div>` : '') +
            streamingTools.map(tool => `<div class="text-[9px] text-gh-accent mt-1">tool: ${esc(tool.name)}</div>`).join('') +
            (streamingDrafts ? `<details class="mt-1"><summary class="text-[9px] text-gh-muted cursor-pointer">Merge: both drafts</summary>
              <div class="text-[9px] text-gh-muted whitespace-pre-wrap mt-1"><span class="text-gh-accent">cache</span>\n${esc(streamingDrafts.cag || '(abstained)')}</div>
              <div class="text-[9px] text-gh-muted whitespace-pre-wrap mt-1"><span class="text-gh-accent">search</span>\n${esc(streamingDrafts.rag || '(abstained)')}</div>
            </details>` : '');
          const box = element.querySelector<HTMLElement>('#local-ai-messages');
          if (box) box.scrollTop = box.scrollHeight;
        };
        const controller = new AbortController();
        streamAbort = controller;
        try {
          const retrieval = currentConfig().localAi.retrieval;
          await client.chatStream(modelId, text, {
            onText: chunk => {
              streamingText += chunk;
              renderStream();
            },
            onStatus: status => {
              streamingStatus = status;
              renderStream();
            },
            onTool: tool => {
              streamingTools.push(tool);
              renderStream();
            },
            onContext: context => {
              if (context.cag) streamingCache = context.cag;
              if (context.rag) streamingHits = context.rag.length;
              renderStream();
            },
            onNotice: notice => {
              streamingNotice = notice.detail;
              renderStream();
            },
            onDrafts: drafts => {
              streamingDrafts = drafts;
              renderStream();
            },
          }, { signal: controller.signal, retrieval, repo: state.repo });
          current.messages.push({ role: 'assistant', text: streamingText || 'No reply text returned by the adapter.' });
        } catch (streamError) {
          const aborted = streamError instanceof Error && streamError.name === 'AbortError';
          if (aborted) {
            current.messages.push({ role: 'assistant', text: streamingText || '(stopped)' });
          } else if (streamingText) {
            // Keep the partial reply rather than replaying the turn.
            current.messages.push({ role: 'assistant', text: streamingText });
          } else {
            try {
              const payload: unknown = await client.chat(modelId, text);
              const reply = payload && typeof payload === 'object' && typeof (payload as Record<string, unknown>).text === 'string'
                ? String((payload as Record<string, unknown>).text)
                : 'No reply text returned by the adapter.';
              current.messages.push({ role: 'assistant', text: reply });
            } catch (error) {
              streaming = false;
              streamingText = '';
              streamingStatus = '';
              streamingTools = [];
              streamingCache = null;
              streamingHits = 0;
              streamingNotice = '';
              streamingDrafts = null;
              render();
              setChatStatus(error instanceof Error ? error.message : String(error));
              return;
            }
          }
        } finally {
          streamAbort = null;
        }
        current.updatedAt = new Date().toISOString();
        saveConversations([current, ...loadConversations().filter(item => item.id !== current.id)]);
        streaming = false;
        streamingText = '';
        streamingStatus = '';
        streamingTools = [];
        streamingCache = null;
        streamingHits = 0;
        streamingNotice = '';
        streamingDrafts = null;
        render();
      };
      element.querySelector('#local-ai-send')!.addEventListener('click', () => void send());
      element.querySelector('#local-ai-stop')?.addEventListener('click', () => streamAbort?.abort());
      element.querySelector<HTMLTextAreaElement>('#local-ai-prompt')!.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          void send();
        }
      });
    }

    if (tab === 'context') {
      element.querySelector<HTMLInputElement>('#local-ai-context')!.addEventListener('change', event => {
        setLocalAiOverride({ workplaceContext: (event.target as HTMLInputElement).checked });
      });
      element.querySelector<HTMLInputElement>('#local-ai-device')!.addEventListener('change', event => {
        setLocalAiOverride({ fullDeviceAccess: (event.target as HTMLInputElement).checked });
      });
      element.querySelector<HTMLInputElement>('#local-ai-gpu')!.addEventListener('change', event => {
        setLocalAiOverride({ useGpu: (event.target as HTMLInputElement).checked });
      });
      const patchRetrieval = (patch: Partial<RetrievalConfig>): void => {
        setLocalAiOverride({ retrieval: { ...currentConfig().localAi.retrieval, ...patch } });
        render();
      };
      element.querySelector<HTMLSelectElement>('#local-ai-rag')?.addEventListener('change', event => {
        patchRetrieval({ rag: (event.target as HTMLSelectElement).value as RetrievalConfig['rag'] });
      });
      element.querySelector<HTMLSelectElement>('#local-ai-cag')?.addEventListener('change', event => {
        patchRetrieval({ cag: (event.target as HTMLSelectElement).value as RetrievalConfig['cag'] });
      });
      element.querySelector<HTMLSelectElement>('#local-ai-fusion')?.addEventListener('change', event => {
        patchRetrieval({ fusion: (event.target as HTMLSelectElement).value as RetrievalConfig['fusion'] });
      });
      element.querySelector<HTMLSelectElement>('#local-ai-scope')?.addEventListener('change', event => {
        patchRetrieval({ scope: (event.target as HTMLSelectElement).value as RetrievalConfig['scope'] });
      });
      RETRIEVAL_SOURCES.forEach(source => {
        element.querySelector<HTMLInputElement>(`#local-ai-source-${source.value}`)?.addEventListener('change', event => {
          const current = currentConfig().localAi.retrieval.sources;
          const next = (event.target as HTMLInputElement).checked
            ? [...current.filter(item => item !== source.value), source.value]
            : current.filter(item => item !== source.value);
          patchRetrieval({ sources: next.length > 0 ? next : ['repo'] });
        });
      });

      const probeStatus = element.querySelector<HTMLElement>('#local-ai-probe-status');
      const probeInput = element.querySelector<HTMLInputElement>('#local-ai-probe');
      const runProbe = async (): Promise<void> => {
        const query = probeInput?.value.trim() ?? '';
        if (!query) {
          if (probeStatus) probeStatus.textContent = 'Type a query first.';
          return;
        }
        const config = currentConfig();
        if (!config.daemon.baseUrl.trim()) {
          if (probeStatus) probeStatus.textContent = 'No daemon URL configured (Settings → Cockpit).';
          return;
        }
        if (probeStatus) probeStatus.textContent = 'Searching…';
        const preview = await searchContext(config.daemon.baseUrl, query, config.localAi.retrieval, state.repo);
        if (!probeStatus) return;
        if (!preview.ok) {
          probeStatus.textContent = `Unavailable: ${preview.error || preview.mode}`;
          return;
        }
        const first = preview.hits[0];
        probeStatus.textContent = `${preview.mode}${preview.degraded ? ' (degraded)' : ''} · ${preview.count} hit(s)` +
          (first ? ` · ${first.path}:${first.lineStart}` : '');
      };
      element.querySelector('#local-ai-probe-run')?.addEventListener('click', () => void runProbe());
      probeInput?.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          void runProbe();
        }
      });
    }
  };

  const probe = async (): Promise<void> => {
    const config = currentConfig();
    const client = createLocalAiClient(resolveLocalAiConfig(config.localAi, config.daemon));
    runtime = await client.probe();
    render();
  };

  render();
  void probe();
  return element;
}
