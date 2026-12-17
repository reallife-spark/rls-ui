import {
  configBundle, currentConfig, resetOverrides, saveToRepo, setConnectionsOverride, setDaemonOverride,
  setLocalAiOverride, setOfficeOverride, setPreferencesOverride,
} from '../persistence.ts';
import {
  CONVERSATION_LISTEN, CONVERSATION_SILENCE, DISPLAY_SWITCH_MODES, LOCALE_PREFERENCES,
  VOICE_PITCH, VOICE_RATE, displaySwitchModeLabel, normalizePreferences,
} from '../data/preferences.ts';
import {
  PAGE_SIZE_OPTIONS, activateConnection, activeConnection, addConnection, connectionDaemonPatch,
  removeConnection, updateConnection, validateConnection,
} from '../data/connections.ts';
import { LOCAL_MODELS, CAG_MODES, FUSION_MODES, RAG_MODES, RETRIEVAL_SCOPES, RETRIEVAL_SOURCES, createLocalAiClient, formatBytes, modelById, resolveLocalAiConfig } from '../data/local-ai.ts';
import { resolveDaemonConfig } from '../data/daemon.ts';
import {
  notificationPermission, notificationsSupported, requestNotificationPermission,
} from '../data/desktop-notifications.ts';
import { applyGlassesProfile, applySnippetOverride, type GlassesProfile } from './theme.ts';
import { events } from '../state.ts';
import type { ConnectionType, RetrievalConfig, RlsConfig, ViewContext } from '../types.ts';

declare const __APP_VERSION__: string;

const CATEGORY_LABELS: Array<[string, string]> = [
  ['permissions', 'Permission requests'],
  ['questions', 'Agent questions'],
  ['completed', 'Session completed'],
  ['errors', 'Errors'],
  ['connection', 'Connection changes'],
];

function esc(value: string): string {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char] as string));
}

function section(title: string, body: string): string {
  return `<section class="border-t border-gh-border pt-2 first:border-t-0 first:pt-0">
    <h3 class="text-[10px] uppercase tracking-wider text-gh-muted mb-1.5">${title}</h3>
    <div class="space-y-1.5">${body}</div>
  </section>`;
}

function field(label: string, input: string, hint?: string): string {
  return `<label class="block text-gh-muted">${label}${input}${hint ? `<span class="block text-[9px] text-gh-muted mt-0.5">${hint}</span>` : ''}</label>`;
}

function toggle(id: string, label: string, checked: boolean, hint?: string, disabled = false): string {
  return `<label class="flex items-start gap-2 text-gh-muted" for="${id}">
    <input id="${id}" type="checkbox" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} class="accent-gh-accent mt-0.5">
    <span>${label}${hint ? `<span class="block text-[9px] text-gh-muted">${hint}</span>` : ''}</span>
  </label>`;
}

function input(id: string, value: string, placeholder = '', type = 'text'): string {
  return `<input id="${id}" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" class="w-full p-1.5 bg-gh-bg border border-gh-border rounded text-[10px] font-mono text-gh-text">`;
}

function numberInput(id: string, value: number, min: number, max: number, step: number): string {
  return `<input id="${id}" type="number" value="${value}" min="${min}" max="${max}" step="${step}" class="w-20 p-1 bg-gh-bg border border-gh-border rounded text-[10px] font-mono text-right text-gh-text">`;
}

function select(id: string, options: Array<[string, string]>, value: string): string {
  return `<select id="${id}" class="w-full p-1.5 bg-gh-bg border border-gh-border rounded text-[10px] text-gh-text">${options.map(
    ([optionValue, label]) => `<option value="${esc(optionValue)}"${optionValue === value ? ' selected' : ''}>${esc(label)}</option>`,
  ).join('')}</select>`;
}

function valueRow(label: string, control: string, hint?: string): string {
  return `<div class="flex items-center justify-between gap-2">
    <span class="text-gh-muted">${label}${hint ? `<span class="block text-[9px]">${hint}</span>` : ''}</span>
    ${control}
  </div>`;
}

function retrievalBlock(retrieval: RetrievalConfig): string {
  const ragHint = RAG_MODES.find(mode => mode.value === retrieval.rag)?.hint ?? '';
  const cagHint = CAG_MODES.find(mode => mode.value === retrieval.cag)?.hint ?? '';
  const fusionHint = FUSION_MODES.find(mode => mode.value === retrieval.fusion)?.hint ?? '';
  const scopeHint = RETRIEVAL_SCOPES.find(scope => scope.value === retrieval.scope)?.hint ?? '';
  const both = retrieval.rag !== 'off' && retrieval.cag !== 'off';
  const hint = (id: string, text: string): string =>
    `<div id="${id}" class="text-[9px] text-gh-muted">${esc(text)}</div>`;
  return `<div class="border-t border-gh-border pt-2 mt-1 space-y-1.5">
    <div class="text-[10px] uppercase tracking-wider text-gh-muted">Retrieval · RAG + CAG</div>
    ${valueRow('RAG', select('rls-rag-mode', RAG_MODES.map(mode => [mode.value, mode.label] as [string, string]), retrieval.rag))}
    ${hint('rls-rag-hint', ragHint)}
    ${valueRow('CAG (cached prefix)', select('rls-cag-mode', CAG_MODES.map(mode => [mode.value, mode.label] as [string, string]), retrieval.cag))}
    ${hint('rls-cag-hint', cagHint)}
    ${valueRow('Fusion', select('rls-fusion-mode', FUSION_MODES.map(mode => [mode.value, mode.label] as [string, string]), retrieval.fusion))}
    ${hint('rls-fusion-hint', fusionHint)}
    <div id="rls-retrieval-note" class="text-[9px] ${both ? 'text-gh-accent' : 'text-gh-muted'}">${both
      ? 'Both layers on: one answer is melded from the cache and the search.'
      : 'Turn both on to meld the two layers.'}</div>
    ${valueRow('Scope', select('rls-retrieval-scope', RETRIEVAL_SCOPES.map(scope => [scope.value, scope.label] as [string, string]), retrieval.scope))}
    ${hint('rls-scope-hint', scopeHint)}
    <div class="text-[10px] text-gh-muted">Sources</div>
    ${RETRIEVAL_SOURCES.map(source => toggle(
      `rls-source-${source.value}`,
      source.label,
      retrieval.sources.includes(source.value),
      source.hint,
    )).join('')}
    ${valueRow('Hits per turn', numberInput('rls-retrieval-limit', retrieval.limit, 1, 20, 1))}
    ${valueRow('Retrieval budget', numberInput('rls-retrieval-budget', retrieval.budget, 1024, 32768, 512) + ' tokens')}
  </div>`;
}

export function buildSettingsPanel(ctx: ViewContext, config: RlsConfig): HTMLElement {
  const voice = config.daemon.voice || { enabled: false, piperUrl: '', language: 'en-US', glasses: 'auto' };
  const preferences = config.preferences;
  const localAi = config.localAi;
  const panel = document.createElement('div');
  panel.id = 'rls-settings';
  panel.className = 'hidden fixed right-2 top-10 z-[80] w-[420px] max-w-[calc(100vw-1rem)] max-h-[calc(100vh-3rem)] overflow-y-auto rounded-lg border border-gh-border bg-gh-elevated shadow-2xl p-3 text-[11px] space-y-3';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Desktop settings and menus');
  panel.tabIndex = -1;

  const connectionRows = (): string => {
    const connections = currentConfig().connections;
    if (connections.entries.length === 0) {
      return '<p class="text-[10px] text-gh-muted">No connections yet. Add the OpenCode server this cockpit should use.</p>';
    }
    return connections.entries.map(entry => `<div class="rounded border border-gh-border bg-gh-bg px-2 py-1.5" data-connection-row="${esc(entry.id)}">
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold text-gh-text truncate">${esc(entry.name)}${entry.active ? ' <span class="text-gh-green">· active</span>' : ''}</span>
        <div class="flex gap-1 shrink-0">
          <button type="button" data-connection-activate="${esc(entry.id)}" class="px-1.5 py-0.5 rounded border border-gh-border hover:border-gh-accent">Use</button>
          <button type="button" data-connection-edit="${esc(entry.id)}" class="px-1.5 py-0.5 rounded border border-gh-border hover:border-gh-accent">Edit</button>
          <button type="button" data-connection-delete="${esc(entry.id)}" class="px-1.5 py-0.5 rounded border border-gh-coral text-gh-coral">Delete</button>
        </div>
      </div>
      <div class="text-[9px] text-gh-muted font-mono truncate">${esc(entry.type)} · ${esc(entry.url)}${entry.directory ? ` · ${esc(entry.directory)}` : ''}</div>
    </div>`).join('');
  };

  panel.innerHTML = `<div class="flex items-center justify-between sticky top-0 bg-gh-elevated pb-1 z-10">
      <span class="font-bold text-gh-accent">Settings &amp; menus</span>
      <button data-close class="text-gh-muted hover:text-gh-text" aria-label="Close settings">✕</button>
    </div>

    ${section('Workspace', `
      <div class="text-gh-muted">Active workspace</div>
      <div class="flex flex-wrap gap-1">${Object.keys(config.workspaces).map(name =>
        `<button type="button" data-workspace="${esc(name)}" class="px-2 py-1 rounded border border-gh-border bg-gh-bg hover:border-gh-accent">${esc(name)}</button>`).join('')}</div>`)}

    ${section('Appearance', `
      ${field('Accent token', `<input id="rls-accent" type="color" value="${esc(config.theme.accent)}" class="w-full h-8 bg-gh-bg border border-gh-border rounded">`)}
      ${field('CSS snippet (applied instantly)', `<textarea id="rls-snippet" rows="3" class="w-full p-2 bg-gh-bg border border-gh-border rounded text-[10px] font-mono text-gh-text" placeholder=".text-gh-accent { letter-spacing: .04em; }">${esc(config.snippets.base || '')}</textarea>`)}
      ${valueRow('Glasses profile', select('rls-glasses', [['auto', 'Auto (wide display)'], ['off', 'Off'], ['on', 'On']] as Array<[string, string]>, voice.glasses))}
      ${toggle('rls-compact-header', 'Compact header', preferences.compactHeader, 'Desktop adaptation of the mobile "Hide native tab header".')}
      ${valueRow('Language', select('rls-locale', LOCALE_PREFERENCES.map(locale => [locale, locale === 'system' ? 'System' : locale] as [string, string]), preferences.locale), 'Desktop UI strings are English in this build.')}`)}

    ${section('Connections', `
      <p class="text-[9px] text-gh-muted">Each connection is an OpenCode server and becomes the daemon seam when activated. URLs are stored locally; secrets are never stored.</p>
      <div id="rls-connection-list" class="space-y-1">${connectionRows()}</div>
      <div class="grid grid-cols-2 gap-1.5 pt-1">
        ${field('Name', input('rls-conn-name', '', 'raxxar'))}
        ${field('Type', select('rls-conn-type', [['local', 'Local'], ['tunnel', 'Tunnel'], ['cloud', 'Cloud']] as Array<[string, string]>, 'local'))}
      </div>
      ${field('Server URL', input('rls-conn-url', '', 'http://127.0.0.1:4096'))}
      ${field('Directory (optional)', input('rls-conn-dir', '', '/mnt/knowledge/home'))}
      <div class="flex gap-1.5">
        <button type="button" id="rls-conn-save" class="px-2 py-1 rounded bg-gh-accent text-gh-bg font-semibold">Add connection</button>
        <button type="button" id="rls-conn-cancel" class="hidden px-2 py-1 rounded border border-gh-border">Cancel edit</button>
      </div>
      <div id="rls-conn-error" class="hidden text-gh-coral text-[10px]"></div>
      ${valueRow('Sessions page size', select('rls-conn-page-size', PAGE_SIZE_OPTIONS.map(size => [String(size), String(size)] as [string, string]), String(config.connections.pageSize)))}`)}

    ${section('Local AI', `
      ${field('Desktop adapter URL', input('rls-localai-url', localAi.runtimeBaseUrl, 'http://127.0.0.1:8790'), 'Optional. Without an adapter, Local AI stays in an honest unavailable state.')}
      ${valueRow('Model', select('rls-localai-model', [['', 'Auto / none'] as [string, string], ...LOCAL_MODELS.map(model => [model.id, model.name] as [string, string])], localAi.modelId))}
      <div id="rls-localai-status" class="text-[10px] text-gh-muted">Runtime status: not checked.</div>
      <div class="flex flex-wrap gap-1.5">
        <button type="button" data-localai-action="download" class="px-2 py-0.5 rounded border border-gh-border">Download</button>
        <button type="button" data-localai-action="load" class="px-2 py-0.5 rounded border border-gh-border">Load</button>
        <button type="button" data-localai-action="test" class="px-2 py-0.5 rounded border border-gh-border">Self-test</button>
        <button type="button" data-localai-action="delete" class="px-2 py-0.5 rounded border border-gh-coral text-gh-coral">Delete</button>
      </div>
      ${toggle('rls-localai-context', 'Workplace context', localAi.workplaceContext, 'Let Local AI read the active workspace context.')}
      ${toggle('rls-localai-device', 'Full device access', localAi.fullDeviceAccess, 'Desktop adaptation of the mobile full-device toggle; requires an adapter that supports it.')}
      ${toggle('rls-localai-gpu', 'Prefer GPU', localAi.useGpu)}
      ${valueRow('Context budget', numberInput('rls-localai-budget', localAi.contextBudget, 1024, 131072, 1024) + ' tokens')}
      ${retrievalBlock(localAi.retrieval)}`)}

    ${section('Cockpit', `
      ${field('Daemon URL', input('rls-daemon-base-url', config.daemon.baseUrl, 'http://<host>:<port>'), 'An empty URL keeps mock mode. Reload to apply.')}
      ${toggle('rls-daemon-enabled', 'Daemon enabled', config.daemon.enabled, 'Probe the daemon health seam.')}
      ${field('Voice daemon URL (Piper proxy)', input('rls-piper-url', voice.piperUrl, 'http://<host>:<port>'))}
      ${toggle('rls-voice-enabled', 'Enable voice controls', voice.enabled)}
      ${field('Voice language', input('rls-voice-language', voice.language, 'en-US'))}
      ${field('Voice type', input('rls-voice-type', preferences.voiceType, 'system default'))}
      ${valueRow('Voice rate', numberInput('rls-voice-rate', preferences.voiceRate, VOICE_RATE.min, VOICE_RATE.max, VOICE_RATE.step) + '×')}
      ${valueRow('Voice pitch', numberInput('rls-voice-pitch', preferences.voicePitch, VOICE_PITCH.min, VOICE_PITCH.max, VOICE_PITCH.step))}
      ${toggle('rls-conversation-mode', 'Conversation mode', preferences.conversationMode, 'Turn-based hands-free listening.')}
      ${valueRow('Silence before send', numberInput('rls-conversation-silence', preferences.conversationSilenceMs, CONVERSATION_SILENCE.min, CONVERSATION_SILENCE.max, CONVERSATION_SILENCE.step) + ' ms')}
      ${valueRow('Reply listen window', numberInput('rls-conversation-listen', preferences.conversationListenMs, CONVERSATION_LISTEN.min, CONVERSATION_LISTEN.max, CONVERSATION_LISTEN.step) + ' ms')}
      ${toggle('rls-conversation-bubble', 'Conversation bubble', preferences.conversationBubble)}
      ${valueRow('Display switch', select('rls-display-switch', DISPLAY_SWITCH_MODES.map(mode => [mode, displaySwitchModeLabel(mode)] as [string, string]), preferences.displaySwitchMode))}
      <p class="text-[9px] text-gh-muted">Voice output still needs the daemon voice capability. A settings URL alone is not a capability.</p>`)}

    ${section('Desktop (Collabora)', `
      ${field('Collabora URL', input('rls-office-editor-url', config.office.editorBaseUrl, 'http://<lan-ip>:9980'))}
      ${field('WOPI URL', input('rls-office-wopi-url', config.office.wopiBaseUrl, 'http://<lan-ip>:8090'))}
      ${field('Default document', input('rls-office-document', config.office.document, 'welcome.docx'))}
      <p class="text-[9px] text-gh-muted">Reload to reconnect the editor.</p>`)}

    ${section('Notifications', `
      ${CATEGORY_LABELS.map(([key, label]) => toggle(
        `rls-notify-${key}`, label, Boolean(preferences.notifications[key as keyof typeof preferences.notifications]),
      )).join('')}
      <div class="flex items-center justify-between gap-2 border-t border-gh-border pt-1.5">
        <span class="text-gh-muted">Browser notification permission</span>
        <span id="rls-notify-permission-state" class="text-[9px] text-gh-muted">${notificationPermission()}</span>
        <button type="button" id="rls-notify-permission" class="px-2 py-0.5 rounded border border-gh-border bg-gh-bg text-[10px]">Request</button>
      </div>
      <p class="text-[9px] text-gh-muted">Notifications are sent only when the category is on, the browser permission is granted, and this tab is not focused.</p>`)}

    ${section('Security', `
      ${toggle('rls-security-lock', 'Require biometric to open', preferences.security.requireBiometric, 'Desktop adaptation: unavailable in the browser build; the OS session owns unlock.', true)}
      ${toggle('rls-security-send', 'Require biometric to send', preferences.security.requireBiometricForMessages, 'Desktop adaptation: unavailable in the browser build.', true)}`)}

    ${section('Two-factor authentication', `
      <div class="flex flex-wrap items-center gap-2">
        <span id="rls-totp-state" class="text-[10px] text-gh-muted">${window.__RLS_AUTH_USER__?.totpEnabled ? 'Enabled' : 'Not enabled'}</span>
        <button type="button" id="rls-totp-enable" class="px-2 py-0.5 rounded border border-gh-border bg-gh-bg text-[10px] ${window.__RLS_AUTH_USER__?.totpEnabled ? 'hidden' : ''}">Enable</button>
        <button type="button" id="rls-totp-disable" class="px-2 py-0.5 rounded border border-gh-border bg-gh-bg text-[10px] ${window.__RLS_AUTH_USER__?.totpEnabled ? '' : 'hidden'}">Disable</button>
      </div>
      <input id="rls-totp-code" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="6-digit code" class="hidden w-28 p-1.5 bg-gh-bg border border-gh-border rounded text-[10px] font-mono text-gh-text">
      <p id="rls-totp-hint" class="text-[9px] text-gh-muted">TOTP codes are required at sign-in once enabled. Keep the recovery codes safe.</p>`)}

    ${section('Privacy', `
      ${toggle('rls-crash-reporting', 'Crash reporting consent', preferences.crashReporting, 'No telemetry sender is configured in this build; the choice is stored only.')}
      <p class="text-[9px] text-gh-muted">
        <a href="https://dzianisv.github.io/opencode-mobile/privacy/" target="_blank" rel="noopener" class="text-gh-accent hover:underline">Privacy policy ↗</a>
        · The mobile consent modal is a desktop adaptation here: the preference is stored, not sent.
      </p>`)}

    ${section('About', `
      ${valueRow('Version', `<span class="text-gh-text font-mono">${esc(typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev')}</span>`)}
      <div class="flex flex-wrap gap-2 text-[10px]">
        <a href="https://opencode.ai/docs" target="_blank" rel="noopener" class="text-gh-accent hover:underline">OpenCode docs ↗</a>
        <a href="https://github.com/reallife-spark/rls-ui" target="_blank" rel="noopener" class="text-gh-accent hover:underline">rls-ui GitHub ↗</a>
        <a href="https://real-life.dev/gitea/reallife-spark/rls-ui" target="_blank" rel="noopener" class="text-gh-accent hover:underline">Gitea ↗</a>
      </div>`)}

    <div class="flex flex-wrap gap-1.5 border-t border-gh-border pt-2">
      <button type="button" data-save class="px-2 py-1 rounded bg-gh-accent text-gh-bg font-semibold">Save to repo</button>
      <button type="button" data-export class="px-2 py-1 rounded border border-gh-border">Export JSON</button>
      <button type="button" data-reset class="px-2 py-1 rounded border border-gh-coral text-gh-coral">Reset to repo default</button>
    </div>
    <div id="rls-settings-status" class="text-[10px] text-gh-muted"></div>`;

  const status = panel.querySelector<HTMLElement>('#rls-settings-status')!;
  const setStatus = (text: string): void => { status.textContent = text; };

  panel.querySelector('[data-close]')!.addEventListener('click', () => panel.classList.add('hidden'));
  panel.querySelectorAll<HTMLElement>('[data-workspace]').forEach(button => {
    button.addEventListener('click', () => {
      ctx.setWorkspace(button.dataset.workspace!);
      panel.classList.add('hidden');
    });
  });

  panel.querySelector<HTMLInputElement>('#rls-accent')!.addEventListener('input', event => {
    ctx.setThemeOverride({ accent: (event.target as HTMLInputElement).value });
  });
  panel.querySelector<HTMLTextAreaElement>('#rls-snippet')!.addEventListener('input', event => {
    applySnippetOverride('base', (event.target as HTMLTextAreaElement).value);
  });

  // --- Connections ---------------------------------------------------------
  let editingId: string | null = null;
  const nameInput = panel.querySelector<HTMLInputElement>('#rls-conn-name')!;
  const urlInput = panel.querySelector<HTMLInputElement>('#rls-conn-url')!;
  const typeInput = panel.querySelector<HTMLSelectElement>('#rls-conn-type')!;
  const dirInput = panel.querySelector<HTMLInputElement>('#rls-conn-dir')!;
  const saveConnectionButton = panel.querySelector<HTMLButtonElement>('#rls-conn-save')!;
  const cancelEditButton = panel.querySelector<HTMLButtonElement>('#rls-conn-cancel')!;
  const connectionError = panel.querySelector<HTMLElement>('#rls-conn-error')!;

  const resetConnectionForm = (): void => {
    editingId = null;
    nameInput.value = '';
    urlInput.value = '';
    typeInput.value = 'local';
    dirInput.value = '';
    saveConnectionButton.textContent = 'Add connection';
    cancelEditButton.classList.add('hidden');
    connectionError.classList.add('hidden');
  };

  const renderConnections = (): void => {
    const list = panel.querySelector<HTMLElement>('#rls-connection-list')!;
    list.innerHTML = connectionRows();
    list.querySelectorAll<HTMLElement>('[data-connection-activate]').forEach(button => {
      button.addEventListener('click', () => {
        const id = button.dataset.connectionActivate!;
        const connections = activateConnection(currentConfig().connections, id);
        setConnectionsOverride(connections);
        const entry = activeConnection(connections);
        if (entry) {
          setDaemonOverride(connectionDaemonPatch(entry));
          setStatus(`${entry.name} is now the active daemon. Reload to apply.`);
        }
        renderConnections();
      });
    });
    list.querySelectorAll<HTMLElement>('[data-connection-edit]').forEach(button => {
      button.addEventListener('click', () => {
        const entry = currentConfig().connections.entries.find(item => item.id === button.dataset.connectionEdit);
        if (!entry) return;
        editingId = entry.id;
        nameInput.value = entry.name;
        urlInput.value = entry.url;
        typeInput.value = entry.type;
        dirInput.value = entry.directory ?? '';
        saveConnectionButton.textContent = 'Save connection';
        cancelEditButton.classList.remove('hidden');
      });
    });
    list.querySelectorAll<HTMLElement>('[data-connection-delete]').forEach(button => {
      button.addEventListener('click', () => {
        setConnectionsOverride(removeConnection(currentConfig().connections, button.dataset.connectionDelete!));
        if (editingId === button.dataset.connectionDelete) resetConnectionForm();
        renderConnections();
      });
    });
  };

  saveConnectionButton.addEventListener('click', () => {
    const draft = {
      name: nameInput.value,
      url: urlInput.value,
      type: typeInput.value as ConnectionType,
      directory: dirInput.value,
    };
    const error = validateConnection(draft);
    if (error) {
      connectionError.textContent = error;
      connectionError.classList.remove('hidden');
      return;
    }
    const connections = editingId
      ? updateConnection(currentConfig().connections, editingId, draft)
      : addConnection(currentConfig().connections, draft, { activate: currentConfig().connections.entries.length === 0 });
    setConnectionsOverride(connections);
    resetConnectionForm();
    renderConnections();
    setStatus('Connections saved to rls-ui:config.');
  });
  cancelEditButton.addEventListener('click', resetConnectionForm);
  panel.querySelector<HTMLSelectElement>('#rls-conn-page-size')!.addEventListener('change', event => {
    setConnectionsOverride({ pageSize: Number((event.target as HTMLSelectElement).value) });
    setStatus('Page size saved.');
  });
  renderConnections();

  // --- Local AI ------------------------------------------------------------
  const localAiUrl = panel.querySelector<HTMLInputElement>('#rls-localai-url')!;
  const localAiModel = panel.querySelector<HTMLSelectElement>('#rls-localai-model')!;
  const localAiStatus = panel.querySelector<HTMLElement>('#rls-localai-status')!;
  const localAiBudget = panel.querySelector<HTMLInputElement>('#rls-localai-budget')!;

  localAiUrl.addEventListener('change', () => {
    setLocalAiOverride({ runtimeBaseUrl: localAiUrl.value.trim() });
    setStatus('Local AI adapter saved. Reload to reconnect.');
  });
  localAiModel.addEventListener('change', () => setLocalAiOverride({ modelId: localAiModel.value }));
  localAiBudget.addEventListener('change', () => setLocalAiOverride({ contextBudget: Number(localAiBudget.value) }));
  panel.querySelector<HTMLInputElement>('#rls-localai-context')!.addEventListener('change', event => {
    setLocalAiOverride({ workplaceContext: (event.target as HTMLInputElement).checked });
  });
  panel.querySelector<HTMLInputElement>('#rls-localai-device')!.addEventListener('change', event => {
    setLocalAiOverride({ fullDeviceAccess: (event.target as HTMLInputElement).checked });
  });
  panel.querySelector<HTMLInputElement>('#rls-localai-gpu')!.addEventListener('change', event => {
    setLocalAiOverride({ useGpu: (event.target as HTMLInputElement).checked });
  });

  // Retrieval: one patch per control, merged over the current settings so the
  // other fields survive. Hints and the "both on" note update in place — the
  // panel node is owned by the shell, so it must not be replaced.
  const patchRetrieval = (patch: Partial<RetrievalConfig>): void => {
    const current = currentConfig().localAi.retrieval;
    setLocalAiOverride({ retrieval: { ...current, ...patch } });
  };
  const setHint = (id: string, text: string): void => {
    const node = panel.querySelector<HTMLElement>(`#${id}`);
    if (node) node.textContent = text;
  };
  const refreshRetrievalNote = (): void => {
    const current = currentConfig().localAi.retrieval;
    const both = current.rag !== 'off' && current.cag !== 'off';
    const note = panel.querySelector<HTMLElement>('#rls-retrieval-note');
    if (!note) return;
    note.textContent = both
      ? 'Both layers on: one answer is melded from the cache and the search.'
      : 'Turn both on to meld the two layers.';
    note.classList.toggle('text-gh-accent', both);
    note.classList.toggle('text-gh-muted', !both);
  };
  const bind = <T extends HTMLElement>(id: string, handler: (element: T) => void): void => {
    const element = panel.querySelector<T>(id);
    if (element) handler(element);
  };
  bind<HTMLSelectElement>('#rls-rag-mode', element => element.addEventListener('change', () => {
    const rag = element.value as RetrievalConfig['rag'];
    patchRetrieval({ rag });
    setHint('rls-rag-hint', RAG_MODES.find(mode => mode.value === rag)?.hint ?? '');
    refreshRetrievalNote();
  }));
  bind<HTMLSelectElement>('#rls-cag-mode', element => element.addEventListener('change', () => {
    const cag = element.value as RetrievalConfig['cag'];
    patchRetrieval({ cag });
    setHint('rls-cag-hint', CAG_MODES.find(mode => mode.value === cag)?.hint ?? '');
    refreshRetrievalNote();
  }));
  bind<HTMLSelectElement>('#rls-fusion-mode', element => element.addEventListener('change', () => {
    const fusion = element.value as RetrievalConfig['fusion'];
    patchRetrieval({ fusion });
    setHint('rls-fusion-hint', FUSION_MODES.find(mode => mode.value === fusion)?.hint ?? '');
  }));
  bind<HTMLSelectElement>('#rls-retrieval-scope', element => element.addEventListener('change', () => {
    const scope = element.value as RetrievalConfig['scope'];
    patchRetrieval({ scope });
    setHint('rls-scope-hint', RETRIEVAL_SCOPES.find(item => item.value === scope)?.hint ?? '');
  }));
  RETRIEVAL_SOURCES.forEach(source => {
    bind<HTMLInputElement>(`#rls-source-${source.value}`, element => element.addEventListener('change', () => {
      const current = currentConfig().localAi.retrieval.sources;
      const next = element.checked
        ? [...current.filter(item => item !== source.value), source.value]
        : current.filter(item => item !== source.value);
      // An empty source list would leave retrieval with nothing to search.
      patchRetrieval({ sources: next.length > 0 ? next : ['repo'] });
    }));
  });
  bind<HTMLInputElement>('#rls-retrieval-limit', element => element.addEventListener('change', () => {
    const value = Number(element.value);
    if (Number.isFinite(value)) patchRetrieval({ limit: value });
  }));
  bind<HTMLInputElement>('#rls-retrieval-budget', element => element.addEventListener('change', () => {
    const value = Number(element.value);
    if (Number.isFinite(value)) patchRetrieval({ budget: value });
  }));

  const localAiClient = createLocalAiClient(resolveLocalAiConfig(localAi, config.daemon));
  void localAiClient.probe().then(runtime => {
    localAiStatus.textContent = runtime.available
      ? `Runtime: ${runtime.backend} · ${runtime.device}${runtime.loadedModelId ? ` · ${runtime.loadedModelId}` : ''}`
      : `Runtime unavailable: ${runtime.reason}`;
  });

  panel.querySelectorAll<HTMLElement>('[data-localai-action]').forEach(button => {
    button.addEventListener('click', async () => {
      const action = button.dataset.localaiAction!;
      const modelId = localAiModel.value;
      if (!modelId) {
        localAiStatus.textContent = 'Select a model first.';
        return;
      }
      try {
        if (action === 'download') await localAiClient.download(modelId);
        else if (action === 'load') await localAiClient.load(modelId, panel.querySelector<HTMLInputElement>('#rls-localai-gpu')!.checked);
        else if (action === 'delete') await localAiClient.remove(modelId);
        else if (action === 'test') await localAiClient.selfTest(modelId);
        localAiStatus.textContent = `${action} requested for ${modelById(modelId)?.name ?? modelId}.`;
      } catch (error) {
        localAiStatus.textContent = error instanceof Error ? error.message : String(error);
      }
    });
  });

  // --- Cockpit / voice / display ------------------------------------------
  const daemonUrl = panel.querySelector<HTMLInputElement>('#rls-daemon-base-url')!;
  const daemonEnabled = panel.querySelector<HTMLInputElement>('#rls-daemon-enabled')!;
  const commitDaemon = (): void => {
    setDaemonOverride({ baseUrl: daemonUrl.value.trim(), enabled: daemonEnabled.checked });
    setStatus('Saved to rls-ui:config — reload to apply.');
  };
  daemonUrl.addEventListener('change', commitDaemon);
  daemonEnabled.addEventListener('change', commitDaemon);

  const piperUrl = panel.querySelector<HTMLInputElement>('#rls-piper-url')!;
  const voiceEnabled = panel.querySelector<HTMLInputElement>('#rls-voice-enabled')!;
  const voiceLanguage = panel.querySelector<HTMLInputElement>('#rls-voice-language')!;
  const glasses = panel.querySelector<HTMLSelectElement>('#rls-glasses')!;
  const commitVoice = (): void => {
    const profile = glasses.value as GlassesProfile;
    setDaemonOverride({
      voice: {
        enabled: voiceEnabled.checked,
        piperUrl: piperUrl.value.trim(),
        language: voiceLanguage.value.trim() || 'en-US',
        glasses: profile,
      },
    });
    applyGlassesProfile(profile);
    events.emit('voice:output');
    setStatus('Voice settings saved to rls-ui:config — reload to apply.');
  };
  [piperUrl, voiceEnabled, voiceLanguage, glasses].forEach(input => input.addEventListener('change', commitVoice));

  const preferencesPatch = (patch: Record<string, unknown>): void => {
    setPreferencesOverride(normalizePreferences({ ...currentConfig().preferences, ...patch }));
  };
  panel.querySelector<HTMLInputElement>('#rls-voice-type')!.addEventListener('change', event => {
    preferencesPatch({ voiceType: (event.target as HTMLInputElement).value });
  });
  panel.querySelector<HTMLInputElement>('#rls-voice-rate')!.addEventListener('change', event => {
    preferencesPatch({ voiceRate: Number((event.target as HTMLInputElement).value) });
  });
  panel.querySelector<HTMLInputElement>('#rls-voice-pitch')!.addEventListener('change', event => {
    preferencesPatch({ voicePitch: Number((event.target as HTMLInputElement).value) });
  });
  panel.querySelector<HTMLInputElement>('#rls-conversation-mode')!.addEventListener('change', event => {
    preferencesPatch({ conversationMode: (event.target as HTMLInputElement).checked });
  });
  panel.querySelector<HTMLInputElement>('#rls-conversation-silence')!.addEventListener('change', event => {
    preferencesPatch({ conversationSilenceMs: Number((event.target as HTMLInputElement).value) });
  });
  panel.querySelector<HTMLInputElement>('#rls-conversation-listen')!.addEventListener('change', event => {
    preferencesPatch({ conversationListenMs: Number((event.target as HTMLInputElement).value) });
  });
  panel.querySelector<HTMLInputElement>('#rls-conversation-bubble')!.addEventListener('change', event => {
    preferencesPatch({ conversationBubble: (event.target as HTMLInputElement).checked });
  });
  panel.querySelector<HTMLSelectElement>('#rls-display-switch')!.addEventListener('change', event => {
    preferencesPatch({ displaySwitchMode: (event.target as HTMLSelectElement).value });
  });
  panel.querySelector<HTMLInputElement>('#rls-compact-header')!.addEventListener('change', event => {
    preferencesPatch({ compactHeader: (event.target as HTMLInputElement).checked });
    document.documentElement.dataset.compactHeader = String((event.target as HTMLInputElement).checked);
  });
  panel.querySelector<HTMLSelectElement>('#rls-locale')!.addEventListener('change', event => {
    preferencesPatch({ locale: (event.target as HTMLSelectElement).value });
  });
  const permissionState = (): void => {
    const state = panel.querySelector<HTMLElement>('#rls-notify-permission-state');
    if (state) state.textContent = notificationsSupported() ? notificationPermission() : 'unsupported';
  };
  panel.querySelector<HTMLElement>('#rls-notify-permission')?.addEventListener('click', () => {
    void requestNotificationPermission().then(permissionState);
  });
  CATEGORY_LABELS.forEach(([key]) => {
    panel.querySelector<HTMLInputElement>(`#rls-notify-${key}`)!.addEventListener('change', event => {
      const enabled = (event.target as HTMLInputElement).checked;
      preferencesPatch({
        notifications: {
          ...currentConfig().preferences.notifications,
          [key]: enabled,
        },
      });
      if (enabled) void requestNotificationPermission().then(permissionState);
    });
  });
  permissionState();
  // Two-factor enrollment: setup returns the secret, enable verifies one code
  // and shows the recovery codes exactly once.
  const authBase = () => {
    const config = currentConfig();
    const resolved = resolveDaemonConfig(config.daemon) || config.daemon;
    return (resolved?.baseUrl ?? '').replace(/\/+$/, '');
  };
  const totpCall = async (path: string, body: unknown): Promise<Record<string, unknown>> => {
    const response = await fetch(`${authBase()}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) throw new Error(String(payload.error ?? `request failed (${response.status})`));
    return payload;
  };
  const totpState = panel.querySelector<HTMLElement>('#rls-totp-state')!;
  const totpHint = panel.querySelector<HTMLElement>('#rls-totp-hint')!;
  const totpEnable = panel.querySelector<HTMLButtonElement>('#rls-totp-enable')!;
  const totpDisable = panel.querySelector<HTMLButtonElement>('#rls-totp-disable')!;
  const setTOTPState = (enabled: boolean): void => {
    if (window.__RLS_AUTH_USER__) window.__RLS_AUTH_USER__.totpEnabled = enabled;
    totpState.textContent = enabled ? 'Enabled' : 'Not enabled';
    totpEnable.classList.toggle('hidden', enabled);
    totpDisable.classList.toggle('hidden', !enabled);
  };
  totpEnable.addEventListener('click', () => {
    totpEnable.disabled = true;
    void (async () => {
      try {
        const setup = await totpCall('/api/auth/totp/setup', {});
        totpHint.textContent = 'Secret: ' + String(setup.secret) + ' — add it to your authenticator app.';
        const code = window.prompt(`Add this secret to your authenticator app:\n\n${String(setup.secret)}\n\nOr open:\n${String(setup.otpauth)}\n\nThen enter the 6-digit code:`);
        if (!code) return;
        const enabled = await totpCall('/api/auth/totp/enable', { code: code.trim() });
        const codes = Array.isArray(enabled.recoveryCodes) ? enabled.recoveryCodes.map(String) : [];
        setTOTPState(true);
        totpHint.textContent = 'Two-factor authentication is on. Store the recovery codes.';
        window.alert(`Two-factor authentication is enabled.\n\nRecovery codes (each works once):\n\n${codes.join('\n')}`);
      } catch (reason) {
        totpHint.textContent = reason instanceof Error ? reason.message : String(reason);
      } finally {
        totpEnable.disabled = false;
      }
    })();
  });
  totpDisable.addEventListener('click', () => {
    totpDisable.disabled = true;
    void (async () => {
      try {
        const password = window.prompt('Confirm your password to disable two-factor authentication:');
        if (!password) return;
        const code = window.prompt('Enter a current 6-digit code (or a recovery code):');
        if (!code) return;
        await totpCall('/api/auth/totp/disable', { password, code: code.trim() });
        setTOTPState(false);
        totpHint.textContent = 'Two-factor authentication is off.';
      } catch (reason) {
        totpHint.textContent = reason instanceof Error ? reason.message : String(reason);
      } finally {
        totpDisable.disabled = false;
      }
    })();
  });

  panel.querySelector<HTMLInputElement>('#rls-crash-reporting')!.addEventListener('change', event => {
    preferencesPatch({ crashReporting: (event.target as HTMLInputElement).checked });
  });

  // --- Office --------------------------------------------------------------
  const officeInputs = {
    editor: panel.querySelector<HTMLInputElement>('#rls-office-editor-url')!,
    wopi: panel.querySelector<HTMLInputElement>('#rls-office-wopi-url')!,
    document: panel.querySelector<HTMLInputElement>('#rls-office-document')!,
  };
  const commitOffice = (changed: keyof typeof officeInputs): void => {
    const wopiBaseUrl = officeInputs.wopi.value.trim();
    const patch = {
      editorBaseUrl: officeInputs.editor.value.trim(),
      wopiBaseUrl,
      document: officeInputs.document.value.trim() || 'welcome.docx',
      manifestUrl: currentConfig().office.manifestUrl,
    };
    if (changed === 'wopi' || !patch.manifestUrl) {
      patch.manifestUrl = wopiBaseUrl ? `${wopiBaseUrl.replace(/\/+$/, '')}/manifest.json` : '';
    }
    setOfficeOverride(patch);
    setStatus('Desktop settings saved to rls-ui:config — reload to apply.');
  };
  officeInputs.editor.addEventListener('change', () => commitOffice('editor'));
  officeInputs.wopi.addEventListener('change', () => commitOffice('wopi'));
  officeInputs.document.addEventListener('change', () => commitOffice('document'));

  // --- Footer --------------------------------------------------------------
  panel.querySelector('[data-save]')!.addEventListener('click', async () => {
    try {
      const result = await saveToRepo();
      setStatus(result.ok ? 'Saved to config/*.json (dev server only)' : `Save failed: ${result.error}`);
    } catch (error) {
      setStatus(`Save unavailable in static build: ${error}`);
    }
  });
  panel.querySelector('[data-export]')!.addEventListener('click', () => {
    const blob = new Blob([configBundle()], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'rls-ui-config.json';
    link.click();
    URL.revokeObjectURL(link.href);
  });
  panel.querySelector('[data-reset]')!.addEventListener('click', () => {
    resetOverrides();
    location.reload();
  });

  return panel;
}
