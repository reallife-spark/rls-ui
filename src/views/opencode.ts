import { openCodeMarkup } from './markup.ts';
import { events, state } from '../state.ts';
import {
  OpenCodeStreamAssembler,
  subscribeOpenCode,
  getOpenCodeProvider,
  type OpenCodeCatalog,
  type OpenCodeEvent,
  type OpenCodeMessage,
  type OpenCodeModelOption,
  type OpenCodePart,
  type OpenCodeSessionSummary,
} from '../data/opencode-client.ts';
import { getRepoRegistry } from '../data/repo-store.ts';
import { getOfficeClient, type OfficeWriteAction, type OfficeWriteActor } from '../data/office-client.ts';
import { getCollaborationClient, type ActivityEntry } from '../data/collaboration-client.ts';
import { attachVisualDocument, currentChannel, isShowMe, setMode, visualMode } from '../data/visual-mode.ts';
import { getVisualSeatClient } from '../data/visual-seat-client.ts';
import { resolveEditorUrl } from '../data/office.ts';
import { currentConfig, setOfficeOverride } from '../persistence.ts';
import { loadOfficeManifest } from './file-explorer.ts';
import { speechTextOnIdle } from '../data/voice-contract.ts';
import { notify } from '../data/desktop-notifications.ts';
import { diffText } from '../data/studio-diff.ts';
import { voiceInput, voiceOutput, voiceStatus } from '../data/voice.ts';
import type { ViewContext } from '../types.ts';

let activeStream: HTMLElement | null = null;
let subscribed = false;
let voiceWired = false;
let sessionBusy = false;
let abortedTurn = false;
let erroredTurn = false;
let lastAssistantText = '';
const assembler = new OpenCodeStreamAssembler();
const pendingPermissionIds = new Set<string>();
const renderedParts = new Set<string>();

let catalog: OpenCodeCatalog | null = null;
let sessions: OpenCodeSessionSummary[] = [];
let activeModel: { providerID: string; modelID: string } | null = null;
let activeAgent = '';
let activeVariant: string | null = null;
let pickerKind: 'sessions' | 'models' | 'agents' | 'variants' | 'commands' | null = null;
let pendingFiles: Array<{ mime: string; url: string; filename?: string }> = [];

function updatePermissionBadge(): void {
  const badge = document.getElementById('opencode-permission-badge');
  if (!badge) return;
  badge.textContent = String(pendingPermissionIds.size);
  badge.classList.toggle('hidden', pendingPermissionIds.size === 0);
}

function pickerStatus(): void {
  const status = document.getElementById('opencode-picker-status');
  if (!status) return;
  status.textContent = getOpenCodeProvider().live
    ? `${catalog?.models.length ?? 0} models · ${sessions.length} sessions`
    : 'offline · no live catalog';
}

function updatePickerLabels(): void {
  const provider = getOpenCodeProvider();
  const activeSession = provider.status().sessionID;
  const session = sessions.find(item => item.id === activeSession);
  const model = catalog?.models.find(item =>
    item.providerID === activeModel?.providerID && item.modelID === activeModel?.modelID);
  const set = (id: string, label: string): void => {
    const button = document.getElementById(id);
    if (button) button.textContent = label;
  };
  set('opencode-sessions-btn', session ? `Sessions · ${session.title.slice(0, 18)}` : 'Sessions');
  set('opencode-model-btn', model ? `Model · ${model.modelName.slice(0, 18)}` : 'Model');
  set('opencode-agent-btn', activeAgent ? `Agent · ${activeAgent}` : 'Agent');
  set('opencode-variant-btn', activeVariant ? `Variant · ${activeVariant}` : 'Auto');
  pickerStatus();
}

function pickerItem(id: string, label: string, detail: string, active = false, attrs = ''): string {
  return `<button type="button" ${attrs} ${id ? `data-picker-id="${escapeHtmlText(id)}"` : ''}
    class="w-full text-left px-2 py-1 rounded border ${active ? 'border-gh-accent bg-gh-accent/10' : 'border-transparent hover:border-gh-border'}">
    <span class="block text-[10px] text-gh-text truncate">${escapeHtmlText(label)}</span>
    <span class="block text-[9px] text-gh-muted truncate">${escapeHtmlText(detail)}</span>
  </button>`;
}

function renderPicker(): void {
  const host = document.getElementById('opencode-picker');
  if (!host) return;
  if (!pickerKind) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }
  host.classList.remove('hidden');
  const provider = getOpenCodeProvider();
  if (!provider.live) {
    host.innerHTML = '<p class="text-[10px] text-gh-muted">OpenCode is offline. The pickers fill in when the daemon advertises the OpenCode capability.</p>';
    return;
  }
  if (pickerKind === 'sessions') {
    host.innerHTML = sessions.length
      ? sessions.map(session => pickerItem(session.id, session.title,
        `${session.directory || 'global'} · ${session.updatedAt ? new Date(session.updatedAt).toLocaleString() : 'no time'}`,
        session.id === provider.status().sessionID, 'data-picker-session')).join('')
      : '<p class="text-[10px] text-gh-muted">No sessions on this server yet.</p>';
    host.querySelectorAll<HTMLElement>('[data-picker-session]').forEach(button => {
      button.addEventListener('click', () => {
        const session = sessions.find(item => item.id === button.dataset.pickerSession);
        if (!session) return;
        provider.selectSession(session.id, session.directory);
        void provider.listMessages(session.id).then(renderSessionMessages).catch(() => undefined);
        updatePickerLabels();
        events.emit('opencode:session', { id: session.id, directory: session.directory });
        closePicker();
      });
    });
    return;
  }
  if (pickerKind === 'models') {
    const groups = new Map<string, OpenCodeModelOption[]>();
    for (const model of catalog?.models ?? []) {
      const group = groups.get(model.providerName) ?? [];
      group.push(model);
      groups.set(model.providerName, group);
    }
    host.innerHTML = groups.size
      ? [...groups.entries()].map(([name, models]) => `<div class="text-[9px] uppercase tracking-wider text-gh-muted px-1 pt-1">${escapeHtmlText(name)}</div>` +
        models.map(model => pickerItem(`${model.providerID}|${model.modelID}`, model.modelName,
          `${model.providerID} · ${model.variants.length ? `${model.variants.length} variants` : 'no variants'}`,
          model.providerID === activeModel?.providerID && model.modelID === activeModel?.modelID,
          'data-picker-model')).join('')).join('')
      : '<p class="text-[10px] text-gh-muted">No models advertised by this server.</p>';
    host.querySelectorAll<HTMLElement>('[data-picker-model]').forEach(button => {
      button.addEventListener('click', () => {
        const [providerID, modelID] = (button.dataset.pickerModel || '').split('|');
        if (!providerID || !modelID) return;
        activeModel = { providerID, modelID };
        activeVariant = null;
        updatePickerLabels();
        closePicker();
      });
    });
    return;
  }
  if (pickerKind === 'agents') {
    host.innerHTML = catalog?.agents.length
      ? catalog.agents.map(agent => pickerItem(agent.name, agent.name,
        [agent.mode, agent.description].filter(Boolean).join(' · ') || 'agent',
        agent.name === activeAgent, 'data-picker-agent')).join('')
      : '<p class="text-[10px] text-gh-muted">No agents advertised by this server.</p>';
    host.querySelectorAll<HTMLElement>('[data-picker-agent]').forEach(button => {
      button.addEventListener('click', () => {
        activeAgent = button.dataset.pickerAgent || '';
        updatePickerLabels();
        closePicker();
      });
    });
    return;
  }
  if (pickerKind === 'variants') {
    const model = catalog?.models.find(item =>
      item.providerID === activeModel?.providerID && item.modelID === activeModel?.modelID);
    const variants = model?.variants ?? [];
    host.innerHTML = pickerItem('', 'Auto', 'Let the server choose the reasoning effort', activeVariant === null, 'data-picker-variant')
      + variants.map(variant => pickerItem(variant, variant, `Reasoning effort: ${variant}`, activeVariant === variant, 'data-picker-variant')).join('');
    host.querySelectorAll<HTMLElement>('[data-picker-variant]').forEach(button => {
      button.addEventListener('click', () => {
        const value = button.dataset.pickerVariant || '';
        activeVariant = value || null;
        updatePickerLabels();
        closePicker();
      });
    });
    return;
  }
  if (pickerKind === 'commands') {
    host.innerHTML = catalog?.commands.length
      ? catalog.commands.map(command => pickerItem(command.name, `/${command.name}`, command.description || 'command', false, 'data-picker-command')).join('')
      : '<p class="text-[10px] text-gh-muted">No slash commands advertised by this server.</p>';
    host.querySelectorAll<HTMLElement>('[data-picker-command]').forEach(button => {
      button.addEventListener('click', () => {
        const input = document.getElementById('opencode-input') as HTMLTextAreaElement | null;
        if (input) {
          input.value = `/${button.dataset.pickerCommand || ''} `;
          input.focus();
        }
        closePicker();
      });
    });
  }
}

function closePicker(): void {
  pickerKind = null;
  renderPicker();
}

async function refreshCatalog(): Promise<void> {
  const provider = getOpenCodeProvider();
  if (!provider.live) {
    catalog = null;
    sessions = [];
    updatePickerLabels();
    return;
  }
  const [nextCatalog, nextSessions] = await Promise.all([
    provider.catalog().catch(() => null),
    provider.listSessions().catch(() => []),
  ]);
  catalog = nextCatalog;
  sessions = nextSessions;
  if (!activeModel && catalog?.defaultModel) activeModel = catalog.defaultModel;
  updatePickerLabels();
}

function addReasoningPart(partId: string, text: string): void {
  if (renderedParts.has(partId)) return;
  renderedParts.add(partId);
  const box = document.getElementById('opencode-messages');
  if (!box) return;
  const card = document.createElement('details');
  card.className = 'rounded-md border border-gh-border bg-gh-panel/50 p-2 text-[10px] text-gh-muted';
  card.dataset.partId = partId;
  const summary = document.createElement('summary');
  summary.className = 'cursor-pointer text-gh-purple font-semibold';
  summary.textContent = 'Reasoning';
  const body = document.createElement('div');
  body.className = 'mt-1 whitespace-pre-wrap selectable-text';
  body.textContent = text;
  card.append(summary, body);
  box.appendChild(card);
  box.scrollTop = box.scrollHeight;
}

function addToolPart(partId: string, part: Extract<OpenCodePart, { type: 'tool' }>): void {
  const box = document.getElementById('opencode-messages');
  if (!box) return;
  let card = box.querySelector<HTMLElement>(`[data-part-id="${CSS.escape(partId)}"]`);
  if (!card) {
    card = document.createElement('details');
    card.className = 'rounded-md border border-gh-border bg-gh-panel/50 p-2 text-[10px]';
    card.dataset.partId = partId;
    box.appendChild(card);
  }
  card.innerHTML = '';
  const summary = document.createElement('summary');
  summary.className = 'cursor-pointer flex items-center justify-between gap-2';
  summary.innerHTML = `<span class="text-gh-accent font-semibold">${escapeHtmlText(part.tool)}</span>` +
    `<span class="text-gh-muted">${escapeHtmlText(part.status || 'pending')}${part.title ? ` · ${escapeHtmlText(part.title)}` : ''}</span>`;
  const body = document.createElement('div');
  body.className = 'mt-1 space-y-1 text-gh-muted';
  if (part.input !== undefined) {
    const input = document.createElement('pre');
    input.className = 'whitespace-pre-wrap break-all text-[9px]';
    input.textContent = typeof part.input === 'string' ? part.input : JSON.stringify(part.input, null, 2);
    body.appendChild(input);
  }
  if (part.output) {
    const output = document.createElement('pre');
    output.className = 'whitespace-pre-wrap break-all text-[9px] text-gh-text';
    output.textContent = part.output;
    body.appendChild(output);
  }
  if (part.error) {
    const error = document.createElement('div');
    error.className = 'text-gh-coral';
    error.textContent = part.error;
    body.appendChild(error);
  }
  const input = isRecord(part.input) ? part.input : {};
  const before = typeof input.old === 'string' ? input.old
    : typeof input.oldString === 'string' ? input.oldString : undefined;
  const after = typeof input.new === 'string' ? input.new
    : typeof input.newString === 'string' ? input.newString
      : typeof input.replacement === 'string' ? input.replacement
        : typeof input.content === 'string' ? input.content : undefined;
  if (before !== undefined && after !== undefined) {
    const diff = diffText(before, after);
    const block = document.createElement('div');
    block.className = 'rounded border border-gh-border bg-gh-bg p-1 font-mono text-[9px]';
    block.innerHTML = `<div class="text-gh-muted mb-0.5">${escapeHtmlText(diff.summary)}</div>` +
      diff.lines.map(line => `<div class="${line.kind === 'add' ? 'text-gh-green' : 'text-gh-coral'} whitespace-pre-wrap break-all">${line.kind === 'add' ? '+' : '−'} ${escapeHtmlText(line.text)}</div>`).join('');
    body.appendChild(block);
  } else if (typeof input.patch === 'string') {
    const patch = document.createElement('pre');
    patch.className = 'whitespace-pre-wrap break-all text-[9px] text-gh-text rounded border border-gh-border bg-gh-bg p-1';
    patch.textContent = input.patch;
    body.appendChild(patch);
  }
  card.append(summary, body);
  box.scrollTop = box.scrollHeight;
}

function messageMetaText(message: OpenCodeMessage): string {
  const parts: string[] = [];
  if (message.model) parts.push(message.model);
  if (message.agent) parts.push(message.agent);
  const tokens = message.tokens;
  if (tokens && (tokens.input || tokens.output || tokens.reasoning)) {
    parts.push(`tokens ${tokens.input ?? 0} in / ${tokens.output ?? 0} out${tokens.reasoning ? ` / ${tokens.reasoning} reasoning` : ''}`);
  }
  if (typeof message.cost === 'number') parts.push(`$${message.cost.toFixed(4)}`);
  return parts.join(' · ');
}

function appendMessageMeta(message: OpenCodeMessage): void {
  const meta = messageMetaText(message);
  const box = document.getElementById('opencode-messages');
  if (!meta || !box) return;
  const div = document.createElement('div');
  div.className = 'text-[9px] text-gh-muted text-right -mt-1.5';
  div.dataset.messageMeta = message.id;
  div.textContent = meta;
  box.appendChild(div);
}

/** The live stream may finish without message.updated token data; re-read the
 *  session once at idle so the turn still gets model/token/cost metadata. */
async function refreshLatestMeta(): Promise<void> {
  const provider = getOpenCodeProvider();
  if (!provider.live) return;
  const sessionID = provider.status().sessionID;
  if (!sessionID) return;
  try {
    const messages = await provider.listMessages(sessionID);
    const last = [...messages].reverse().find(message => message.role === 'assistant'
      && (message.tokens !== undefined || typeof message.cost === 'number' || message.model !== undefined));
    if (!last) return;
    const box = document.getElementById('opencode-messages');
    if (!box) return;
    let meta = box.querySelector<HTMLElement>('[data-live-meta="true"]');
    if (!meta) {
      meta = document.createElement('div');
      meta.className = 'text-[9px] text-gh-muted text-right -mt-1.5';
      meta.dataset.liveMeta = 'true';
      box.appendChild(meta);
    }
    meta.textContent = messageMetaText(last);
  } catch {
    // Metadata is best-effort; a missing endpoint must not affect the turn.
  }
}

function renderSessionMessages(messages: OpenCodeMessage[]): void {
  const box = document.getElementById('opencode-messages');
  if (!box) return;
  box.innerHTML = '';
  renderedParts.clear();
  for (const message of messages) {
    const text = message.parts.filter((part): part is Extract<OpenCodePart, { type: 'text' }> => part.type === 'text')
      .map(part => part.text).join('\n');
    if (text) addOpenCodeMessage(message.role, text);
    message.parts.forEach((part, index) => {
      if (part.type === 'reasoning') addReasoningPart(`${message.id}-reasoning-${index}`, part.text);
      if (part.type === 'tool') addToolPart(`${message.id}-tool-${index}`, part);
    });
    if (message.role === 'assistant') appendMessageMeta(message);
  }
}

function addQuestionRequest(request: Record<string, unknown>, fallbackSessionID: string): void {
  const requestID = typeof request.id === 'string' ? request.id : '';
  if (!requestID) return;
  const host = document.getElementById('opencode-question-host');
  if (!host) return;
  const questions = Array.isArray(request.questions) ? request.questions.filter(isRecord) : [];
  const first = questions[0] ?? {};
  const options = Array.isArray(first.options) ? first.options.filter(isRecord) : [];
  const card = document.createElement('div');
  card.className = 'mb-1.5 rounded-md border border-gh-purple/40 bg-gh-purple/10 p-2 text-[10px]';
  card.dataset.questionId = requestID;
  const header = typeof first.header === 'string' ? first.header : 'Input needed';
  const prompt = typeof first.question === 'string' ? first.question : 'The assistant has a question.';
  card.innerHTML = `<div class="font-semibold text-gh-purple mb-1">${escapeHtmlText(header)}</div>` +
    `<div class="text-gh-text mb-1.5 whitespace-pre-wrap">${escapeHtmlText(prompt)}</div>` +
    `<div class="flex flex-wrap gap-1">${options.map((option, index) =>
      `<button type="button" data-question-option="${index}" class="px-2 py-0.5 rounded border border-gh-border bg-gh-bg text-gh-text hover:border-gh-purple">${escapeHtmlText(
        typeof option.label === 'string' ? option.label : String(option.label ?? 'Option'))}</button>`).join('')}` +
    `<button type="button" data-question-dismiss class="px-2 py-0.5 rounded border border-gh-coral text-gh-coral">Dismiss</button></div>`;
  host.appendChild(card);
  const sessionID = typeof request.sessionID === 'string' ? request.sessionID
    : getOpenCodeProvider().status().sessionID || fallbackSessionID;
  card.querySelectorAll<HTMLElement>('[data-question-option]').forEach(button => {
    button.addEventListener('click', () => {
      const option = options[Number(button.dataset.questionOption)];
      const answer = typeof option?.label === 'string' ? option.label : '';
      void getOpenCodeProvider().replyQuestion(sessionID, requestID, [[answer]])
        .catch(() => undefined);
      card.remove();
    });
  });
  card.querySelector('[data-question-dismiss]')?.addEventListener('click', () => {
    void getOpenCodeProvider().rejectQuestion(sessionID, requestID).catch(() => undefined);
    card.remove();
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

export function addOpenCodeMessage(role: 'user' | 'assistant', text: string, streaming = false): HTMLElement | null {
  const box = document.getElementById('opencode-messages');
  if (!box) return null;
  const element = document.createElement('div');
  const isUser = role === 'user';
  element.className = `rounded-md border p-2.5 ${isUser ? 'bg-gh-purple/10 border-gh-purple/40' : 'bg-gh-panel/60 border-gh-border'}`;
  element.innerHTML = `<div class="flex items-center justify-between mb-1">` +
    `<span class="${isUser ? 'text-gh-purple' : 'text-gh-accent'} font-bold text-[10px]">${isUser ? 'you' : '◈ opencode'}</span>` +
    `<span class="text-[9px] text-gh-muted">${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></div>` +
    `<div class="text-[11px] selectable-text" data-message-text></div>`;
  element.querySelector<HTMLElement>('[data-message-text]')!.textContent = text;
  if (streaming) {
    element.id = 'opencode-stream-active';
    element.dataset.streaming = 'true';
    activeStream = element;
  }
  box.appendChild(element);
  box.scrollTop = box.scrollHeight;
  return element;
}

function appendOpenCodeStream(text: string): void {
  const box = document.getElementById('opencode-messages');
  if (!box) return;
  if (!activeStream?.isConnected) activeStream = document.getElementById('opencode-stream-active');
  const target = activeStream?.querySelector<HTMLElement>('[data-message-text]');
  if (!target) return;
  target.textContent = text;
  box.scrollTop = box.scrollHeight;
}

function eventSessionID(event: OpenCodeEvent): string | null {
  const id = event.data.sessionID;
  return typeof id === 'string' && id ? id : null;
}

function addOpenCodePermission(requestID: string, action: string, sessionID: string): void {
  const box = document.getElementById('opencode-messages');
  if (!box) return;
  const element = document.createElement('div');
  element.className = 'rounded-md border border-gh-purple/40 bg-gh-purple/10 p-2.5';
  element.dataset.permission = requestID;
  pendingPermissionIds.add(requestID);
  updatePermissionBadge();
  const label = document.createElement('div');
  label.className = 'text-[10px] font-bold text-gh-purple mb-1.5';
  label.textContent = `permission requested · ${action}`;
  const controls = document.createElement('div');
  controls.className = 'flex gap-1.5';
  const decide = (decision: 'once' | 'reject') => {
    void getOpenCodeProvider().replyPermission(sessionID, requestID, decision).then(() => {
      label.textContent = `permission ${decision} · ${action}`;
      controls.remove();
      pendingPermissionIds.delete(requestID);
      updatePermissionBadge();
      events.emit('opencode:permission', { id: requestID, sessionID, decision });
    }).catch(() => {
      label.textContent = `permission failed · ${action}`;
      controls.remove();
      pendingPermissionIds.delete(requestID);
      updatePermissionBadge();
    });
  };
  for (const [text, decision] of [['Approve', 'once'], ['Deny', 'reject']] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'px-2 py-0.5 rounded border border-gh-border bg-gh-bg text-[10px] text-gh-text hover:opacity-80';
    button.textContent = text;
    button.onclick = () => decide(decision);
    controls.appendChild(button);
  }
  element.append(label, controls);
  box.appendChild(element);
  box.scrollTop = box.scrollHeight;
}

export function handleOpenCodeEvent(event: OpenCodeEvent): void {
  // /api/event is server-wide: ignore events from sessions other than ours.
  // Filesystem events carry no session id and remain global by design.
  const eventSession = eventSessionID(event);
  const activeSession = getOpenCodeProvider().status().sessionID;
  if (eventSession !== null && eventSession !== activeSession) return;

  if (event.type === 'session.text.started') {
    sessionBusy = true;
    abortedTurn = false;
    erroredTurn = false;
    lastAssistantText = '';
    document.querySelector('#opencode-messages [data-live-meta="true"]')?.remove();
    const started = assembler.push(event);
    if (started !== null) lastAssistantText = started;
    addOpenCodeMessage('assistant', '', true);
    events.emit('opencode:stream', { text: '' });
    return;
  }
  if (event.type === 'session.text.delta' || event.type === 'session.text.ended') {
    const text = assembler.push(event);
    if (text !== null) {
      lastAssistantText = text;
      appendOpenCodeStream(text);
      events.emit('opencode:stream', { text });
    }
    if (event.type === 'session.text.ended') {
      activeStream?.removeAttribute('id');
      activeStream = null;
    }
    return;
  }
  if (event.type === 'session.idle') {
    // Cancelled and failed runs also reach idle; speechTextOnIdle keeps them quiet.
    const spoke = sessionBusy && !abortedTurn && !erroredTurn && lastAssistantText;
    const spoken = speechTextOnIdle({
      previousStatus: sessionBusy ? 'busy' : 'idle',
      status: 'idle',
      aborted: abortedTurn,
      errored: erroredTurn,
      text: lastAssistantText,
    });
    if (spoke) notify('completed', 'OpenCode finished', lastAssistantText);
    sessionBusy = false;
    lastAssistantText = '';
    if (spoken) void voiceOutput().speak(spoken);
    void refreshLatestMeta();
    return;
  }
  if (event.type === 'session.error') {
    const message = typeof event.data.message === 'string' ? event.data.message : 'The OpenCode turn failed.';
    notify('errors', 'OpenCode error', message);
    return;
  }
  if (event.type === 'permission.asked') {
    const id = typeof event.data.id === 'string' ? event.data.id : '';
    const action = typeof event.data.action === 'string' ? event.data.action : 'tool use';
    if (id) addOpenCodePermission(id, action, eventSession || activeSession || '');
    notify('permissions', 'OpenCode permission requested', action);
    events.emit('opencode:permission', event.data);
    return;
  }
  if (event.type === 'question.asked') {
    addQuestionRequest(event.data, activeSession || '');
    const questions = Array.isArray(event.data.questions) ? event.data.questions : [];
    const first = questions[0] && typeof questions[0] === 'object' ? questions[0] as Record<string, unknown> : {};
    notify('questions', 'OpenCode needs input',
      typeof first.question === 'string' ? first.question : 'The assistant has a question.');
    events.emit('opencode:question', event.data);
    return;
  }
  if (event.type === 'question.replied' || event.type === 'question.rejected') {
    const requestID = typeof event.data.requestID === 'string' ? event.data.requestID
      : typeof event.data.id === 'string' ? event.data.id : '';
    if (requestID) {
      document.querySelector(`[data-question-id="${CSS.escape(requestID)}"]`)?.remove();
    }
    return;
  }
  if (event.type === 'message.updated') {
    const info = isRecord(event.data.info) ? event.data.info : event.data;
    if (!isRecord(info) || info.role !== 'assistant') return;
    const tokens = isRecord(info.tokens) ? info.tokens : null;
    const model = typeof info.modelID === 'string' ? info.modelID
      : isRecord(info.model) && typeof info.model.id === 'string' ? info.model.id : '';
    const pieces: string[] = [];
    if (model) pieces.push(model);
    if (tokens) {
      pieces.push(`tokens ${typeof tokens.input === 'number' ? tokens.input : 0} in / ` +
        `${typeof tokens.output === 'number' ? tokens.output : 0} out` +
        `${typeof tokens.reasoning === 'number' ? ` / ${tokens.reasoning} reasoning` : ''}`);
    }
    if (typeof info.cost === 'number') pieces.push(`$${info.cost.toFixed(4)}`);
    if (pieces.length === 0) return;
    const box = document.getElementById('opencode-messages');
    if (!box) return;
    let meta = box.querySelector<HTMLElement>('[data-live-meta="true"]');
    if (!meta) {
      meta = document.createElement('div');
      meta.className = 'text-[9px] text-gh-muted text-right -mt-1.5';
      meta.dataset.liveMeta = 'true';
      box.appendChild(meta);
    }
    meta.textContent = pieces.join(' · ');
    return;
  }
  if (event.type === 'message.part.updated') {
    const raw = isRecord(event.data.part) ? event.data.part : event.data;
    if (!isRecord(raw)) return;
    const partID = typeof raw.id === 'string' ? raw.id : '';
    if (!partID) return;
    if (raw.type === 'reasoning' && typeof raw.text === 'string') {
      addReasoningPart(partID, raw.text);
      return;
    }
    if (raw.type === 'tool') {
      const toolState = isRecord(raw.state) ? raw.state : {};
      const output = Array.isArray(toolState.content)
        ? toolState.content.map(item => isRecord(item) && typeof item.text === 'string' ? item.text : '').filter(Boolean).join('\n')
        : typeof toolState.output === 'string' ? toolState.output : undefined;
      addToolPart(partID, {
        type: 'tool',
        tool: typeof raw.name === 'string' ? raw.name : typeof raw.tool === 'string' ? raw.tool : 'tool',
        ...(typeof toolState.title === 'string' ? { title: toolState.title } : {}),
        ...(typeof toolState.status === 'string' ? { status: toolState.status } : {}),
        ...(toolState.input !== undefined ? { input: toolState.input } : {}),
        ...(output ? { output } : {}),
        ...(isRecord(toolState.error) && typeof toolState.error.message === 'string'
          ? { error: toolState.error.message } : {}),
      });
      return;
    }
    return;
  }
  if (event.type === 'filesystem.changed') {
    const detail = { file: typeof event.data.file === 'string' ? event.data.file : '', event: event.data.event };
    events.emit('file:edited', detail);
    document.dispatchEvent(new CustomEvent('file:edited', { detail }));
  }
}

function showModeIndicator(): void {
  const indicator = document.getElementById('opencode-mode');
  if (!indicator) return;
  const state = visualMode();
  indicator.dataset.mode = state.mode;
  indicator.textContent = state.mode === 'visual'
    ? `Visual mode${state.driver ? ` · ${state.driver} driving` : ''}`
    : 'API mode';
  indicator.classList.toggle('text-gh-purple', state.mode === 'visual');
  indicator.classList.toggle('text-gh-muted', state.mode === 'api');
}

export function renderActivity(entries: ActivityEntry[]): void {
  const list = document.getElementById('opencode-activity-list');
  if (!list) return;
  if (entries.length === 0) {
    list.innerHTML = '<div id="opencode-activity-empty">No recorded edits yet</div>';
    return;
  }
  list.replaceChildren();
  for (const entry of entries) {
    const row = document.createElement('div');
    row.className = 'flex items-start gap-1.5 border-b border-gh-border/60 pb-1 last:border-0';
    const when = new Date(entry.timestamp);
    const time = Number.isNaN(when.getTime()) ? entry.timestamp : when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    row.innerHTML = `<span class="text-[9px] text-gh-muted shrink-0">${time}</span>` +
      `<span class="${entry.actor.kind === 'ai' ? 'text-gh-purple' : 'text-gh-accent'} shrink-0">${entry.actor.kind === 'ai' ? '◈' : '●'}</span>` +
      `<span class="text-gh-text truncate">${escapeHtmlText(entry.actor.displayName)} · ${escapeHtmlText(entry.action)} ${escapeHtmlText(entry.target.id)}</span>` +
      `<span class="text-[9px] text-gh-muted ml-auto shrink-0">${escapeHtmlText(entry.channel)}</span>`;
    list.appendChild(row);
  }
}

function escapeHtmlText(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string);
}

async function refreshActivity(): Promise<void> {
  const client = getCollaborationClient();
  if (!client.status().available) return;
  const limit = currentConfig().collaboration?.ui?.activityLimit || 50;
  renderActivity(await client.activity(limit));
}

/** "Show me" on a document attaches the daemon-managed headless Collabora seat
 *  with the AI's own WOPI identity. With no visual capability configured the
 *  mode still switches, and the seat simply stays offline. */
async function attachActiveDocument(): Promise<void> {
  if (!getVisualSeatClient().status().available) return;
  const office = currentConfig().office;
  if (!office?.document) return;
  try {
    let token: string | undefined;
    const seats = getCollaborationClient();
    if (seats.status().available) {
      token = (await seats.seats(office.document)).find(seat => seat.kind === 'ai')?.token;
    }
    const url = await resolveEditorUrl(office, token);
    if (url) await attachVisualDocument(url);
  } catch {
    // Offline office stays in API mode's fallback; visual mode is still live.
  }
}

export function runOpenCodePrompt(
  text: string,
  files?: Array<{ mime: string; url: string; filename?: string }>,
): void {
  // A new prompt supersedes any previous turn; its completion must not speak.
  events.emit('opencode:abort');
  abortedTurn = true;
  sessionBusy = false;
  addOpenCodeMessage('user', text || `[${files?.length ?? 0} attachment(s)]`);
  if (isShowMe(text)) {
    setMode('visual', 'show-me');
    showModeIndicator();
    void attachActiveDocument();
    addOpenCodeMessage('assistant', 'Switching to Visual mode. I will use computer-user on the active document or Desktop sandbox; your input takes priority and releases my control.');
    return;
  }
  const provider = getOpenCodeProvider();
  if (provider.live) {
    void (async () => {
      try {
        const repo = getRepoRegistry().find(item => item.id === state.repo);
        const sessionID = await provider.ensureSession(repo?.cwd || state.cwd);
        if (!sessionID) throw new Error('no session');
        const slash = /^\/(\S+)\s*([\s\S]*)$/.exec(text);
        const command = slash && catalog?.commands.some(item => item.name === slash[1]) ? slash : null;
        if (command) {
          await provider.command(sessionID, command[1], command[2]);
        } else {
          await provider.prompt(sessionID, text, {
            model: activeModel ?? undefined,
            agent: activeAgent || undefined,
            variant: activeVariant ?? undefined,
            ...(files && files.length > 0 ? { files } : {}),
          });
        }
        updatePickerLabels();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        events.emit('opencode:error', { message });
        addOpenCodeMessage('assistant', `OpenCode is unavailable: ${message}`);
      }
    })();
    return;
  }

  const lowered = text.toLowerCase();
  let reply: string;
  if (lowered.includes('doc') || lowered.includes('report')) {
    reply = 'I can draft that into the active Studio document. Use “Ask AI to Draft Section” to review the diff, or tell me the section title.';
    document.dispatchEvent(new CustomEvent('rls:doc-edit'));
  } else if (lowered.includes('ui') || lowered.includes('patch') || lowered.includes('theme')) {
    reply = 'Applying a live component mutation in the Studio UI Canvas now.';
    document.dispatchEvent(new CustomEvent('rls:ui-mutation', { detail: lowered.includes('neon') ? 'cyber' : 'compact' }));
  } else if (lowered.includes('vm') || lowered.includes('gui') || lowered.includes('office') || lowered.includes('collabora')) {
    reply = 'The VM workspace is the live noVNC sandbox. Open the Desktop workspace for the Collabora editor, or use rls-doc for file-level changes.';
  } else if (lowered.includes('graph') || lowered.includes('link') || lowered.includes('backlink')) {
    reply = `Graph is scoped to ${state.cwd}: ${state.nodes.length} nodes, ${state.links.length} edges. Select a node to inspect its links and backlinks.`;
  } else {
    reply = `Working in ${state.cwd}${state.focusFile ? ` with focus on ${state.focusFile}` : ''}. Ask me to edit the doc, patch the UI, open the VM, or explain the graph.`;
  }
  window.setTimeout(() => addOpenCodeMessage('assistant', reply), 450);
}

function officeStatus(message: string): void {
  const status = document.getElementById('opencode-office-status');
  if (status) status.textContent = message;
}

function voicePromptInput(): HTMLTextAreaElement | null {
  return document.getElementById('opencode-input') as HTMLTextAreaElement | null;
}

function updateVoiceUi(): void {
  const toggle = document.getElementById('opencode-voice-toggle');
  const status = document.getElementById('opencode-voice-status');
  const input = voicePromptInput();
  if (!toggle || !status) return;
  const current = voiceStatus();
  const listening = voiceInput().listening;
  toggle.textContent = listening ? 'Stop' : 'Mic';
  if (input) {
    input.readOnly = listening;
    input.dataset.listening = listening ? 'true' : 'false';
  }
  const level = current.error ? 'error' : listening ? 'listening' : 'ready';
  status.dataset.voiceStatus = level;
  status.textContent = !current.supported
    ? 'voice unavailable'
    : current.error
      ? `voice error: ${current.error}`
      : listening
        ? 'listening…'
        : current.muted
          ? 'muted'
          : `voice ready · ${current.provider}`;
}

function wireVoice(element: HTMLElement): void {
  if (voiceWired) return;
  voiceWired = true;

  element.querySelector<HTMLElement>('[data-voice-toggle]')?.addEventListener('click', () => {
    if (voiceInput().listening) voiceInput().stop();
    else voiceInput().start();
    updateVoiceUi();
  });
  element.querySelector<HTMLElement>('[data-voice-mute]')?.addEventListener('click', event => {
    const button = event.currentTarget as HTMLElement;
    const next = button.dataset.muted !== 'true';
    button.dataset.muted = String(next);
    button.textContent = next ? 'Unmute' : 'Mute';
    voiceOutput().mute(next);
    updateVoiceUi();
  });

  events.on('voice:start', updateVoiceUi);
  events.on('voice:result', payload => {
    const text = (payload as { text?: string } | undefined)?.text || '';
    const input = voicePromptInput();
    if (input && text) input.value = text;
    updateVoiceUi();
  });
  events.on('voice:end', payload => {
    const text = (payload as { text?: string | null } | undefined)?.text;
    const input = voicePromptInput();
    if (input && text) input.value = text;
    updateVoiceUi();
    input?.focus();
  });
  events.on('voice:error', () => updateVoiceUi());
  events.on('voice:output', () => updateVoiceUi());
  events.on('opencode:abort', () => {
    abortedTurn = true;
    voiceOutput().stop();
  });
  events.on('opencode:error', () => {
    erroredTurn = true;
    voiceOutput().stop();
  });

  // The pane can be replaced by a workspace switch; never leave the mic hot.
  const observer = new MutationObserver(() => {
    if (document.getElementById('opencode-voice-toggle')) return;
    observer.disconnect();
    voiceInput().close();
    voiceOutput().stop();
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

async function runOfficeAction(action: OfficeWriteAction, nameInput: HTMLInputElement, textInput: HTMLInputElement): Promise<void> {
  const rawName = nameInput.value.trim();
  const name = rawName
    ? (rawName.toLowerCase().endsWith('.docx') ? rawName : `${rawName}.docx`)
    : `report-${Date.now()}.docx`;
  const text = textInput.value.trim() || `Assistant report section generated at ${new Date().toISOString()}`;
  const client = getOfficeClient();

  // Absent office/daemon keeps today's simulated pane and makes no request.
  if (!client.status().available) {
    runOpenCodePrompt(`office document ${name}: ${text}`);
    return;
  }

  addOpenCodeMessage('user', `${action === 'create' ? 'Draft report' : 'Append section'}: ${name}`);
  officeStatus('writing…');
  try {
    const seats = await getCollaborationClient().seats(name);
    const seat = seats.find(item => item.kind === 'ai');
    const actor: OfficeWriteActor | undefined = seat
      ? { kind: 'ai', id: seat.id, displayName: seat.displayName, session: seat.session }
      : undefined;
    const channel = currentChannel();
    const result = await client.write(action, name, text, { actor, channel });
    if (!result.ok) {
      officeStatus(result.locked ? 'locked' : 'write failed');
      addOpenCodeMessage('assistant', result.error || 'Office write failed.');
      return;
    }
    officeStatus('written');
    if (action === 'create') setOfficeOverride({ document: name });
    const refresh = { name, action };
    void loadOfficeManifest(currentConfig().office.manifestUrl);
    document.dispatchEvent(new CustomEvent('office:refresh', { detail: refresh }));
    events.emit('collab:activity', refresh);
    void refreshActivity();
    addOpenCodeMessage('assistant',
      `${action === 'create' ? 'Created' : 'Updated'} ${name} in the shared office repository via ${channel} mode. The editor and graph are refreshing.`);
  } catch (error) {
    officeStatus('write failed');
    addOpenCodeMessage('assistant', `Office write failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

type OpenCodeTab = 'chat' | 'desktop';

function setActiveTab(element: HTMLElement, tab: OpenCodeTab): void {
  const chatPanel = element.querySelector<HTMLElement>('#opencode-chat-panel')!;
  const desktopPanel = element.querySelector<HTMLElement>('#opencode-desktop-panel')!;
  const chatButton = element.querySelector<HTMLButtonElement>('#opencode-tab-chat')!;
  const desktopButton = element.querySelector<HTMLButtonElement>('#opencode-tab-desktop')!;
  const active = 'px-2 py-0.5 rounded text-[10px] border border-gh-border bg-gh-accent text-gh-bg font-semibold';
  const idle = 'px-2 py-0.5 rounded text-[10px] border border-gh-border text-gh-muted hover:text-gh-text';
  element.dataset.opencodeTab = tab;
  chatButton.className = tab === 'chat' ? active : idle;
  desktopButton.className = tab === 'desktop' ? active : idle;
  chatPanel.style.display = tab === 'chat' ? 'flex' : 'none';
  desktopPanel.style.display = tab === 'desktop' ? 'flex' : 'none';
}

/** The Desktop frame is the primary OpenCode window; Chat is the offline fallback. */

/**
 * Posted by the gate's sign-in page (server/auth_http.go) when a frame
 * navigation arrives without a cockpit session. The frame is cross-origin, so
 * this message is the only reliable signal that the pane is not really loaded.
 */
export const OPENCODE_AUTH_MESSAGE = 'rls-auth-required';

function wireDesktopTabs(element: HTMLElement): void {
  const chatButton = element.querySelector<HTMLButtonElement>('#opencode-tab-chat')!;
  const desktopButton = element.querySelector<HTMLButtonElement>('#opencode-tab-desktop')!;
  const desktopStatus = element.querySelector<HTMLElement>('#opencode-desktop-status')!;
  const modelTag = element.querySelector<HTMLElement>('#opencode-model-tag');
  const frame = element.querySelector<HTMLIFrameElement>('#opencode-desktop-frame')!;
  const banner = element.querySelector<HTMLElement>('#opencode-desktop-banner')!;
  const headerMic = element.querySelector<HTMLButtonElement>('#opencode-header-mic');

  const uiUrl = (): string => getOpenCodeProvider().status().uiUrl || '';
  const uiOrigin = (): string => {
    try {
      return new URL(uiUrl()).origin;
    } catch {
      return '';
    }
  };

  const showBanner = (message: string, action: 'frame' | 'page' = 'frame'): void => {
    banner.textContent = message;
    banner.dataset.action = action;
    banner.classList.remove('hidden');
  };
  const hideBanner = (): void => { banner.classList.add('hidden'); };

  // A rejected frame still fires `load` (it loaded the gate's page), so track
  // the rejection on the element instead of trusting the load event. Re-wiring
  // on `daemon:ready` creates a second closure, so the flag must be shared.
  const loadFrame = (): void => {
    const url = uiUrl();
    if (!url || frame.dataset.loaded === 'true') return;
    frame.dataset.authRequired = 'false';
    frame.dataset.loaded = 'true';
    frame.dataset.ready = 'false';
    frame.src = url;
    window.setTimeout(() => {
      if (frame.dataset.authRequired === 'true') return;
      if (frame.dataset.ready !== 'true') {
        showBanner('OpenCode Desktop is taking too long. Click to retry, or use Chat.');
      }
    }, 8000);
  };

  if (element.dataset.desktopWired !== 'true') {
    element.dataset.desktopWired = 'true';
    chatButton.addEventListener('click', () => setActiveTab(element, 'chat'));
    desktopButton.addEventListener('click', () => {
      if (!uiUrl()) return;
      loadFrame();
      setActiveTab(element, 'desktop');
    });
    headerMic?.addEventListener('click', () => {
      setActiveTab(element, 'chat');
      element.querySelector<HTMLButtonElement>('#opencode-voice-toggle')?.click();
    });
    window.addEventListener('message', event => {
      if (event.origin !== uiOrigin()) return;
      const data = event.data as { type?: unknown } | null;
      if (!data || data.type !== OPENCODE_AUTH_MESSAGE) return;
      frame.dataset.authRequired = 'true';
      frame.dataset.loaded = 'false';
      frame.dataset.ready = 'false';
      showBanner('OpenCode Desktop needs a cockpit sign-in. Click here to reload, or use Chat.', 'page');
      setActiveTab(element, 'desktop');
    });
    frame.addEventListener('load', () => {
      if (frame.dataset.authRequired === 'true') return;
      frame.dataset.ready = 'true';
      hideBanner();
    });
    frame.addEventListener('error', () => {
      showBanner('OpenCode Desktop failed to load. Click to retry, or use Chat.');
      setActiveTab(element, 'chat');
    });
    banner.addEventListener('click', () => {
      if (banner.dataset.action === 'page') {
        window.location.reload();
        return;
      }
      if (!uiUrl()) return;
      frame.dataset.loaded = 'false';
      frame.src = 'about:blank';
      loadFrame();
      setActiveTab(element, 'desktop');
    });
    banner.title = 'Click to retry';
  }

  const url = uiUrl();
  if (!url) {
    desktopButton.disabled = true;
    desktopButton.title = 'OpenCode Desktop UI proxy is not available';
    desktopStatus.textContent = 'offline';
    if (modelTag) modelTag.textContent = getOpenCodeProvider().live ? 'chat only' : 'daemon offline';
    if (element.dataset.opencodeTab !== 'chat') setActiveTab(element, 'chat');
    return;
  }
  desktopButton.disabled = false;
  desktopButton.title = 'OpenCode Desktop';
  desktopStatus.textContent = 'live';
  if (modelTag) {
    try {
      modelTag.textContent = new URL(url).host;
    } catch {
      modelTag.textContent = 'desktop';
    }
  }
  loadFrame();
  setActiveTab(element, 'desktop');
}

let desktopWiringSubscribed = false;

/** Re-wire every mounted OpenCode leaf once the daemon advertises its UI proxy.
 *  The shell mounts views before the asynchronous daemon probe resolves, so the
 *  first wiring legitimately sees no uiUrl. */
function subscribeDesktopWiring(): void {
  if (desktopWiringSubscribed) return;
  desktopWiringSubscribed = true;
  events.on('daemon:ready', () => {
    document.querySelectorAll<HTMLElement>('[data-view="opencode"]').forEach(element => wireDesktopTabs(element));
  });
}

export function createOpenCode(_ctx: ViewContext): HTMLElement {
  const element = document.createElement('aside');
  element.id = 'pane-right';
  element.dataset.view = 'opencode';
  element.innerHTML = openCodeMarkup;
  wireVoice(element);
  subscribeDesktopWiring();
  wireDesktopTabs(element);

  const input = element.querySelector<HTMLTextAreaElement>('#opencode-input')!;
  const fileInput = element.querySelector<HTMLInputElement>('#opencode-file-input')!;
  const attachStatus = element.querySelector<HTMLElement>('#opencode-attach-status')!;
  const attachList = element.querySelector<HTMLElement>('#opencode-attach-list')!;
  const renderAttachments = (): void => {
    attachStatus.textContent = pendingFiles.length ? `${pendingFiles.length} attached` : '';
    attachList.innerHTML = pendingFiles.map((file, index) =>
      `<span class="inline-flex items-center gap-1 rounded border border-gh-border bg-gh-panel px-1.5 py-0.5 text-[9px] text-gh-text">` +
      `<span class="truncate max-w-[140px]">${escapeHtmlText(file.filename || file.mime)}</span>` +
      `<button type="button" data-remove-attachment="${index}" class="text-gh-coral" aria-label="Remove attachment">×</button></span>`).join('');
    attachList.querySelectorAll<HTMLElement>('[data-remove-attachment]').forEach(button => {
      button.addEventListener('click', () => {
        pendingFiles.splice(Number(button.dataset.removeAttachment), 1);
        renderAttachments();
      });
    });
  };
  renderAttachments();
  element.querySelector<HTMLElement>('#opencode-attach')?.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const selected = [...(fileInput.files ?? [])].slice(0, 4);
    fileInput.value = '';
    for (const file of selected) {
      if (file.size > 8 * 1024 * 1024) continue;
      const url = await new Promise<string | null>(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      });
      if (url) pendingFiles.push({ mime: file.type || 'application/octet-stream', url, filename: file.name });
    }
    renderAttachments();
  });
  element.querySelector<HTMLFormElement>('#opencode-form')!.addEventListener('submit', event => {
    event.preventDefault();
    const value = input.value.trim();
    if (!value && pendingFiles.length === 0) return;
    const files = pendingFiles;
    pendingFiles = [];
    input.value = '';
    renderAttachments();
    closePicker();
    runOpenCodePrompt(value, files);
  });
  input.addEventListener('input', () => {
    if (input.value.startsWith('/') && !input.value.includes(' ')) {
      pickerKind = 'commands';
      renderPicker();
    } else if (pickerKind === 'commands') {
      closePicker();
    }
  });
  element.querySelector<HTMLElement>('#opencode-sessions-btn')?.addEventListener('click', () => {
    pickerKind = pickerKind === 'sessions' ? null : 'sessions';
    void refreshCatalog().then(renderPicker);
  });
  element.querySelector<HTMLElement>('#opencode-model-btn')?.addEventListener('click', () => {
    pickerKind = pickerKind === 'models' ? null : 'models';
    void refreshCatalog().then(renderPicker);
  });
  element.querySelector<HTMLElement>('#opencode-agent-btn')?.addEventListener('click', () => {
    pickerKind = pickerKind === 'agents' ? null : 'agents';
    void refreshCatalog().then(renderPicker);
  });
  element.querySelector<HTMLElement>('#opencode-variant-btn')?.addEventListener('click', () => {
    pickerKind = pickerKind === 'variants' ? null : 'variants';
    renderPicker();
  });
  element.querySelector<HTMLElement>('#opencode-session-new')?.addEventListener('click', () => {
    const provider = getOpenCodeProvider();
    if (!provider.live) {
      updatePickerLabels();
      return;
    }
    const repo = getRepoRegistry().find(item => item.id === state.repo);
    provider.selectSession('', null);
    void provider.ensureSession(repo?.cwd || state.cwd)
      .then(() => refreshCatalog())
      .then(() => {
        const box = document.getElementById('opencode-messages');
        if (box) box.innerHTML = '';
        updatePickerLabels();
      })
      .catch(() => undefined);
  });
  events.on('daemon:ready', () => { void refreshCatalog(); });
  void refreshCatalog();
  element.querySelectorAll<HTMLElement>('[data-quick-prompt]').forEach(button => {
    button.addEventListener('click', () => runOpenCodePrompt(button.dataset.quickPrompt!));
  });
  element.querySelectorAll<HTMLElement>('[data-office-action]').forEach(button => {
    button.addEventListener('click', () => {
      void runOfficeAction(
        button.dataset.officeAction as OfficeWriteAction,
        element.querySelector<HTMLInputElement>('#opencode-office-name')!,
        element.querySelector<HTMLInputElement>('#opencode-office-text')!,
      );
    });
  });
  if (!subscribed) {
    subscribed = true;
    subscribeOpenCode(handleOpenCodeEvent);
    document.addEventListener('office:status', () => {
      officeStatus(getOfficeClient().status().available ? 'bridge ready' : 'bridge offline');
    });
    events.on('collab:activity', () => { void refreshActivity(); });
    events.on('desktop:input-mode', () => showModeIndicator());
    events.on('collab:seats', () => { void refreshActivity(); });
  }
  officeStatus(getOfficeClient().status().available ? 'bridge ready' : 'bridge offline');
  showModeIndicator();
  updateVoiceUi();
  void refreshActivity();
  return element;
}
