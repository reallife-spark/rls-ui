import { centerHeaderMarkup, headerMarkup, overlayMarkup } from './views/markup.ts';
import { focusFile, renderFileTree, switchRepository } from './views/file-explorer.ts';
import { setGraphMode, disposeGraph, updateGraphStats } from './views/graph.ts';
import { appendTerminalLine, requestTerminalCommand } from './views/terminal.ts';
import { addOpenCodeMessage } from './views/opencode.ts';
import { requestDocEdit, applyUiMutation, renderLiveUiSandbox, setStudioMode } from './views/studio.ts';
import { CLUSTER_NODES, type ClusterSample, type TelemetryProvider } from './data/telemetry.ts';
import { VIEW_REGISTRY } from './views/registry.ts';
import { mountSplit, type SplitRenderContext } from './split-container.ts';
import { currentConfig, resetOverrides, setActiveWorkspace, setMonitorOverride, setWorkspaceOverride } from './persistence.ts';
import { buildMonitorCommand, customMonitorTargets, validateMonitorDraft } from './data/monitor.ts';
import { applyTheme, applyThemeOverride } from './ui/theme.ts';
import { buildSettingsPanel } from './ui/settings-panel.ts';
import { escapeHtml, events } from './state.ts';
import type { MonitorTarget, SplitNode, ViewContext, ViewNode } from './types.ts';

function element(html: string): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html.trim();
  return wrapper.firstElementChild as HTMLElement;
}

let displayedSamples: ClusterSample[] = CLUSTER_NODES;

function renderTelemetryStrip(samples: ClusterSample[]): void {
  displayedSamples = samples;
  const strip = document.getElementById('cluster-strip');
  if (!strip) return;
  strip.innerHTML = samples.map((node, i) => {
    // Live samples carry rolling history; the simulated provider keeps the
    // original eight decorative bars so the offline strip is unchanged.
    const history = node.cpuHistory ?? [];
    const recent = history.slice(-8);
    const bars = history.length
      ? Array.from({ length: 8 }, (_, k) => {
        const value = recent[k];
        const height = value === undefined
          ? 2 : Math.min(12, Math.max(2, Math.round(value / 100 * 12)));
        return `<span class="w-[2px] rounded-sm bg-gh-accent/70" style="height:${height}px"></span>`;
      }).join('')
      : Array.from({ length: 8 }, (_, k) =>
        `<span class="w-[2px] rounded-sm bg-gh-accent/70" style="height:${3 + ((k * 3 + i * 5) % 9)}px"></span>`).join('');
    const stale = node.stale === true;
    return `<button data-telemetry-node="${escapeHtml(node.id)}" data-index="${i}" class="flex items-center gap-1.5 px-2 py-0.5 rounded bg-gh-bg border border-gh-border hover:border-gh-accent transition text-[10px] shrink-0 whitespace-nowrap" title="${escapeHtml(node.role)}"${stale ? ' data-telemetry-stale="true"' : ''}>` +
      `<span class="w-1.5 h-1.5 rounded-full ${stale ? 'bg-gh-muted' : 'bg-gh-green'} inline-block"></span>` +
      `<span class="font-semibold text-gh-text">${escapeHtml(node.id)}</span>` +
      `<span class="text-gh-muted telemetry-detail">CPU <b id="cpu-${i}" class="text-gh-text font-normal">${node.cpu}%</b></span>` +
      `<span class="text-gh-muted telemetry-detail">GPU <b id="gpu-${i}" class="text-gh-accent font-normal">${node.gpu}%</b></span>` +
      `<span id="spark-${i}" class="telemetry-detail flex items-end gap-[1px] h-3">${bars}</span></button>`;
  }).join('');
}

function showClusterPopover(index: number): void {
  const node = displayedSamples[index] ?? CLUSTER_NODES[index];
  const popover = document.getElementById('cluster-popover');
  if (!node || !popover) return;
  const stats: Array<[string, string]> = [
    ['CPU', `${node.cpu}%`], ['GPU/NPU', `${node.gpu}%`], ['MEM', `${node.mem}%`], ['TEMP', `${node.temp}°C`],
  ];
  const cores = node.cores ?? [];
  const coreBars = cores.length
    ? cores.map((value, i) => `<div class="flex items-center gap-1" data-core-index="${i}">` +
      `<span class="text-gh-muted w-6">C${i}</span>` +
      `<span class="flex-1 h-1.5 rounded bg-gh-bg overflow-hidden"><span class="block h-full bg-gh-accent/70" style="width:${Math.min(100, Math.max(0, value))}%"></span></span>` +
      `<span class="text-gh-text w-8 text-right">${value}%</span></div>`).join('')
    : `<div class="text-gh-muted" data-core-index="none">per-core detail unavailable (simulated)</div>`;
  const processes = node.processes ?? [];
  const processRows = processes.length
    ? processes.map(proc => `<div class="flex justify-between gap-2" data-process-pid="${proc.pid}">` +
      `<span class="text-gh-text truncate">${escapeHtml(proc.name)}</span>` +
      `<span class="text-gh-muted">${escapeHtml(proc.gpuMem ?? `#${proc.pid}`)}</span></div>`).join('')
    : `<div class="text-gh-muted" data-process-pid="none">no process data (simulated)</div>`;
  const throttle = node.throttled === true
    ? `<span class="text-red-400 font-semibold" data-telemetry-throttle="true">thermal throttle</span>`
    : `<span class="text-gh-green" data-telemetry-throttle="false">nominal</span>`;
  const stale = node.stale === true
    ? `<span class="text-red-400 font-semibold" data-telemetry-stale="true">STALE / OFFLINE</span>`
    : '';
  const monitorTarget = currentConfig().monitor.targets.find(target => target.id === node.id);
  const monitorButton = monitorTarget
    ? `<button data-monitor-node="${escapeHtml(node.id)}" class="mt-2 w-full px-2 py-1 rounded bg-gh-accent/15 border border-gh-accent/40 text-gh-accent hover:bg-gh-accent/25 text-[10px] font-semibold">▶ Monitor with ${escapeHtml(monitorTarget.command)}</button>`
    : '';
  popover.innerHTML = `<div class="flex items-center justify-between mb-2">` +
    `<span class="font-bold text-gh-accent text-[12px]">${escapeHtml(node.id)}</span>` +
    `<span class="text-gh-muted">${escapeHtml(node.role)} ${stale}</span></div>` +
    `<div class="grid grid-cols-4 gap-2 text-center">${stats.map(([label, value]) =>
      `<div class="rounded bg-gh-bg border border-gh-border p-1.5"><div class="text-gh-muted text-[9px]">${label}</div><div class="text-gh-text font-semibold">${value}</div></div>`).join('')}</div>` +
    `<div class="mt-2 text-[10px] text-gh-muted">VRAM / unified memory: <span class="text-gh-text">${escapeHtml(node.vram)}</span> · thermal: ${throttle}</div>` +
    `<div class="mt-2" data-telemetry-cores><div class="text-gh-muted mb-1">Per-core load</div>${coreBars}</div>` +
    `<div class="mt-2" data-telemetry-processes><div class="text-gh-muted mb-1">Running processes</div>${processRows}</div>` +
    monitorButton;
  popover.classList.remove('hidden');
}

export interface Shell {
  workspace(): string;
  setWorkspace(name: string): void;
  setThemeOverride(tokens: Record<string, string>): void;
  resetOverrides(): void;
}

export function createShell(host: HTMLElement, telemetry: TelemetryProvider): Shell {
  let config = currentConfig();
  const app = element('<div class="flex flex-col h-full w-full min-h-0"></div>');
  app.appendChild(element(headerMarkup));
  overlayMarkup.trim().split(/\n\s*\n/).forEach(block => app.appendChild(element(block)));
  const container = document.createElement('div');
  container.id = 'workspace-container';
  container.className = 'flex-1 flex w-full min-h-0 overflow-hidden';
  app.appendChild(container);
  host.appendChild(app);

  const centerElement = document.createElement('section');
  centerElement.id = 'pane-center';
  centerElement.dataset.view = 'center';
  centerElement.className = 'h-full flex flex-col min-w-0 overflow-hidden';
  centerElement.appendChild(element(centerHeaderMarkup));
  const centerBody = document.createElement('div');
  centerBody.className = 'flex-1 min-h-0 overflow-hidden flex flex-col';
  centerElement.appendChild(centerBody);
  app.appendChild(centerElement);

  const ctx: ViewContext = {
    workspace: config.active,
    config,
    setWorkspace: name => shell.setWorkspace(name),
    setThemeOverride: tokens => shell.setThemeOverride(tokens),
    resetOverrides: () => shell.resetOverrides(),
    emit: (event, payload) => events.emit(event, payload),
    on: (event, handler) => { events.on(event, handler); },
  };

  const renderContext: SplitRenderContext = {
    renderChild(node: ViewNode, path: string) {
      // Every workspace keeps its centre split at root child 1; missing one
      // here leaves #pane-center empty and collapses the layout on reload.
      if (/^(cockpit|studio|vm|desktop|gitea)-root:1$/.test(path)) {
        centerBody.replaceChildren();
        mountSplit(centerBody, node as SplitNode, renderContext);
        return centerElement;
      }
      if (node.type === 'leaf') {
        const host = document.createElement('div');
        host.className = 'w-full h-full min-h-0 overflow-hidden flex flex-col';
        VIEW_REGISTRY[node.view].mount(host, ctx, node.state);
        return host;
      }
      // Text tabs are not needed in phase 1: mount the first child directly.
      const first = node.children[0];
      return renderContext.renderChild(first, node.id);
    },
    onRatioChange(node: SplitNode) {
      const workspace = config.workspaces[config.active];
      if (!workspace) return;
      setWorkspaceOverride(config.active, workspace);
    },
  };

  const applyTerminalDrawer = (): void => {
    const workspace = config.workspaces[config.active];
    const split = document.querySelector<HTMLElement>('[data-split="cockpit-center"]');
    const button = document.getElementById('btn-terminal-toggle');
    const open = workspace?.terminalOpen === true;
    split?.classList.toggle('terminal-collapsed', !open);
    if (button) {
      button.setAttribute('aria-pressed', String(open));
      button.classList.toggle('text-gh-accent', open);
      button.classList.toggle('text-gh-muted', !open);
    }
    const dot = document.getElementById('terminal-state-dot');
    if (dot) {
      dot.classList.toggle('bg-gh-green', open);
      dot.classList.toggle('bg-gh-muted', !open);
    }
  };

  const renderMonitorTargets = (): void => {
    const host = document.getElementById('monitor-targets');
    if (!host) return;
    host.innerHTML = customMonitorTargets(currentConfig().monitor.targets).map(target =>
      `<span class="inline-flex items-center rounded border border-gh-border bg-gh-bg overflow-hidden">` +
        `<button data-monitor-target="${escapeHtml(target.id)}" class="px-1.5 py-0.5 text-[10px] text-gh-text hover:text-gh-accent" title="Start ${escapeHtml(target.command)} on ${escapeHtml(target.label)}">▶ ${escapeHtml(target.label)}</button>` +
        `<button data-remove-monitor="${escapeHtml(target.id)}" class="px-1 text-[10px] text-gh-muted hover:text-gh-coral border-l border-gh-border" title="Remove ${escapeHtml(target.label)}">×</button>` +
      `</span>`).join('');
  };

  const launchMonitor = (target: MonitorTarget): void => {
    if (shell.workspace() !== 'cockpit') shell.setWorkspace('cockpit');
    const workspace = config.workspaces.cockpit;
    if (workspace && workspace.terminalOpen !== true) {
      workspace.terminalOpen = true;
      setWorkspaceOverride('cockpit', workspace);
      applyTerminalDrawer();
      events.emit('terminal:toggle', true);
    }
    requestTerminalCommand(buildMonitorCommand(target), target.label);
  };

  mountSplit(container, config.workspaces[config.active].main, renderContext);
  applyTerminalDrawer();

  // Center header controls.
  const setActiveButtons = (name: string) => {
    const activeMode = name === 'cockpit' ? 'graph' : name;
    document.querySelectorAll<HTMLElement>('[data-workspace]').forEach(button => {
      if (button.closest('#rls-settings')) return;
      const active = button.dataset.workspace === activeMode;
      button.classList.toggle('bg-gh-accent', active);
      button.classList.toggle('text-gh-bg', active);
      button.classList.toggle('text-gh-muted', !active);
    });
    ['graph', 'studio', 'vm', 'desktop', 'gitea', 'local-ai'].forEach(mode => {
      const control = document.getElementById(`controls-${mode}`);
      if (control) control.classList.toggle('hidden', mode !== activeMode);
    });
    document.querySelectorAll<HTMLElement>('.mode-switcher [role="tab"]').forEach(tab => {
      const active = tab.dataset.workspace === activeMode;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
  };

  const shell: Shell = {
    workspace: () => config.active,
    setWorkspace(name: string) {
      const target = name === 'graph' ? 'cockpit' : name;
      if (!config.workspaces[target]) return;
      disposeGraph();
      config = currentConfig();
      ctx.config = config;
      config.active = target;
      setActiveWorkspace(target);
      ctx.workspace = target;
      centerBody.replaceChildren();
      mountSplit(centerBody, config.workspaces[target].main.children[1] as SplitNode, renderContext);
      applyTerminalDrawer();
      setActiveButtons(target);
      updateGraphStats();
    },
    setThemeOverride(tokens: Record<string, string>) {
      applyThemeOverride(tokens);
      events.emit('graph:style:changed');
    },
    resetOverrides() {
      resetOverrides();
      applyTheme(currentConfig().theme);
      renderMonitorTargets();
      events.emit('graph:style:changed');
    },
  };

  // Header mode buttons.
  document.querySelectorAll<HTMLElement>('[data-workspace]').forEach(button => {
    if (button.closest('#rls-settings')) return;
    button.addEventListener('click', () => shell.setWorkspace(button.dataset.workspace!));
  });
  document.getElementById('btn-terminal-toggle')?.addEventListener('click', () => {
    if (config.active !== 'cockpit') return;
    const workspace = config.workspaces.cockpit;
    if (!workspace) return;
    workspace.terminalOpen = !(workspace.terminalOpen === true);
    setWorkspaceOverride('cockpit', workspace);
    applyTerminalDrawer();
    events.emit('terminal:toggle', workspace.terminalOpen);
  });
  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.key !== '`') return;
    if (config.active !== 'cockpit') return;
    event.preventDefault();
    document.getElementById('btn-terminal-toggle')?.click();
  });
  const modeTabs = [...document.querySelectorAll<HTMLElement>('.mode-switcher [role="tab"]')];
  document.querySelector('.mode-switcher')?.addEventListener('keydown', event => {
    const key = (event as KeyboardEvent).key;
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
    event.preventDefault();
    const index = modeTabs.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    const target = key === 'Home' ? 0
      : key === 'End' ? modeTabs.length - 1
      : (index + (key === 'ArrowRight' ? 1 : modeTabs.length - 1)) % modeTabs.length;
    const next = modeTabs[target];
    next.focus();
    next.click();
  });

  document.querySelectorAll<HTMLElement>('[data-studio-mode]').forEach(button => {
    button.addEventListener('click', () => {
      setStudioMode(button.dataset.studioMode === 'editor' ? 'editor' : 'context');
    });
  });

  document.querySelectorAll<HTMLElement>('[data-editor-pane]').forEach(button => {
    button.addEventListener('click', () => {
      setStudioMode('editor');
      const pane = button.dataset.editorPane === 'ui' ? 'ui' : 'doc';
      document.getElementById('studio-doc-container')?.classList.toggle('hidden', pane !== 'doc');
      document.getElementById('studio-ui-container')?.classList.toggle('hidden', pane !== 'ui');
      document.querySelectorAll<HTMLElement>('[data-editor-pane]').forEach(other => {
        const active = other === button;
        other.classList.toggle('bg-gh-purple', active);
        other.classList.toggle('text-gh-bg', active);
        other.classList.toggle('text-gh-muted', !active);
      });
    });
  });

  document.getElementById('reset-layout-btn')!.addEventListener('click', () => {
    resetOverrides();
    config = currentConfig();
    location.reload();
  });

  const settingsButton = document.createElement('button');
  settingsButton.className = 'px-2 py-0.5 rounded bg-gh-bg border border-gh-border hover:border-gh-accent text-[10px]';
  settingsButton.textContent = 'Settings';
  settingsButton.setAttribute('aria-haspopup', 'dialog');
  settingsButton.setAttribute('aria-controls', 'rls-settings');
  settingsButton.setAttribute('aria-expanded', 'false');
  document.querySelector('header .flex.items-center.gap-3')?.appendChild(settingsButton);
  const settings = buildSettingsPanel(ctx, config);
  app.appendChild(settings);

  const setSettingsOpen = (open: boolean) => {
    settings.classList.toggle('hidden', !open);
    settingsButton.setAttribute('aria-expanded', String(open));
    if (open) settings.focus();
  };
  settingsButton.addEventListener('click', () => setSettingsOpen(settings.classList.contains('hidden')));
  settings.addEventListener('click', event => {
    if ((event.target as HTMLElement).closest('[data-close], [data-workspace]')) setSettingsOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !settings.classList.contains('hidden')) {
      setSettingsOpen(false);
      settingsButton.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!settings.classList.contains('hidden') && !settings.contains(event.target as Node) && !settingsButton.contains(event.target as Node)) {
      setSettingsOpen(false);
    }
  });

  let popoverIndex: number | null = null;
  document.getElementById('cluster-strip')!.addEventListener('click', event => {
    const pill = (event.target as HTMLElement).closest<HTMLElement>('[data-telemetry-node]');
    if (pill) {
      popoverIndex = Number(pill.dataset.index);
      showClusterPopover(popoverIndex);
    }
  });
  document.getElementById('cluster-popover')?.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-monitor-node]');
    if (!button) return;
    const target = currentConfig().monitor.targets.find(item => item.id === button.dataset.monitorNode);
    if (!target) return;
    document.getElementById('cluster-popover')?.classList.add('hidden');
    popoverIndex = null;
    launchMonitor(target);
  });

  const monitorForm = document.getElementById('monitor-form') as HTMLFormElement | null;
  const monitorError = document.getElementById('monitor-form-error');
  const setMonitorError = (message: string): void => {
    if (!monitorError) return;
    monitorError.textContent = message;
    monitorError.classList.toggle('hidden', !message);
  };
  const closeMonitorForm = (): void => {
    monitorForm?.classList.add('hidden');
    setMonitorError('');
  };
  document.getElementById('btn-add-monitor')?.addEventListener('click', () => {
    if (!monitorForm) return;
    monitorForm.classList.toggle('hidden');
    if (!monitorForm.classList.contains('hidden')) {
      (document.getElementById('monitor-host') as HTMLInputElement | null)?.focus();
    }
  });
  document.getElementById('btn-close-monitor-form')?.addEventListener('click', closeMonitorForm);
  monitorForm?.addEventListener('submit', event => {
    event.preventDefault();
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value ?? '';
    const monitor = currentConfig().monitor;
    const result = validateMonitorDraft({
      label: value('monitor-label'),
      host: value('monitor-host'),
      user: value('monitor-user'),
      port: value('monitor-port'),
      command: (document.getElementById('monitor-command') as HTMLSelectElement | null)?.value ?? 'auto',
    }, monitor.patterns, monitor.targets);
    if (!result.ok) {
      setMonitorError(result.error);
      return;
    }
    const duplicate = monitor.targets.find(target =>
      target.host === result.target.host && target.user === result.target.user &&
      target.port === result.target.port && target.command === result.target.command);
    if (!duplicate) {
      setMonitorOverride({ ...monitor, targets: [...monitor.targets, result.target] });
      renderMonitorTargets();
    }
    monitorForm.reset();
    closeMonitorForm();
    launchMonitor(duplicate ?? result.target);
  });
  document.getElementById('monitor-targets')?.addEventListener('click', event => {
    const remove = (event.target as HTMLElement).closest<HTMLElement>('[data-remove-monitor]');
    if (remove) {
      const id = remove.dataset.removeMonitor ?? '';
      const monitor = currentConfig().monitor;
      setMonitorOverride({ ...monitor, targets: monitor.targets.filter(target => target.id !== id) });
      renderMonitorTargets();
      return;
    }
    const launch = (event.target as HTMLElement).closest<HTMLElement>('[data-monitor-target]');
    if (!launch) return;
    const target = currentConfig().monitor.targets.find(item => item.id === launch.dataset.monitorTarget);
    if (target) launchMonitor(target);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeMonitorForm();
  });
  document.addEventListener('click', event => {
    if (!monitorForm || monitorForm.classList.contains('hidden')) return;
    const target = event.target as HTMLElement;
    if (monitorForm.contains(target) || target.closest('#btn-add-monitor')) return;
    closeMonitorForm();
  });

  document.addEventListener('click', event => {
    const popover = document.getElementById('cluster-popover');
    if (popover && !popover.contains(event.target as Node) && !(event.target as HTMLElement).closest('#cluster-strip')) {
      popover.classList.add('hidden');
      popoverIndex = null;
    }
  });
  renderTelemetryStrip(telemetry.sample());
  renderMonitorTargets();
  telemetry.subscribe(samples => {
    renderTelemetryStrip(samples);
    // Studio's UI sandbox renders the same live samples as the strip.
    events.emit('telemetry:samples', samples);
    const popover = document.getElementById('cluster-popover');
    if (popoverIndex !== null && popover && !popover.classList.contains('hidden')) {
      showClusterPopover(popoverIndex);
    }
  });
  telemetry.start();

  // Cross-view events.
  events.on('repo:switch', payload => { void switchRepository(payload as string); });
  events.on('file:focus', payload => { focusFile(payload as string); renderFileTree(); });
  events.on('graph:select', payload => events.emit('file:focus', payload));
  events.on('graph:mode', payload => setGraphMode(payload as '2d' | '3d'));
  events.on('terminal:line', payload => {
    const line = payload as { text: string; cls?: string };
    appendTerminalLine(line.text, line.cls);
  });
  document.addEventListener('rls:message', event => {
    const detail = (event as CustomEvent<{ role: 'user' | 'assistant'; text: string }>).detail;
    addOpenCodeMessage(detail.role, detail.text);
  });
  document.addEventListener('rls:doc-edit', () => { shell.setWorkspace('studio'); requestDocEdit(); });
  document.addEventListener('rls:ui-mutation', event => {
    shell.setWorkspace('studio');
    applyUiMutation((event as CustomEvent<'compact' | 'cyber' | 'alert'>).detail);
    renderLiveUiSandbox();
  });

  setActiveButtons('cockpit');
  return shell;
}
