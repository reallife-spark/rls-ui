import { escapeHtml, events } from '../state.ts';
import { getDesktopClient, type DesktopSandbox } from '../data/desktop-client.ts';
import { humanTakeover, releaseDriver } from '../data/visual-mode.ts';
import { attachFramebuffer, type Framebuffer } from '../data/framebuffer.ts';
import { currentConfig } from '../persistence.ts';
import {
  createVmConnection, defaultPurpose, loadVmConnections, markVmConnectionUsed, removeVmConnection,
  saveVmConnections, sortVmConnections, upsertVmConnection, type VmConnection, type VmConnectionKind,
} from '../data/vm-connections.ts';
import type { ViewContext } from '../types.ts';
import { connectVm, deleteVmConnection, detachVm, fetchVmActive, listVmConnections, saveVmConnection } from '../data/vm.ts';
import { getDaemonRuntime } from '../data/daemon-runtime.ts';

export const vmMarkup = `
  <section id="view-vm-workspace" class="w-full h-full flex flex-col bg-gh-bg text-gh-text">
    <div class="pane-header flex items-center justify-between shrink-0">
      <div class="flex items-center gap-2 min-w-0">
        <span class="text-[11px] font-bold">▣ VM sandbox</span>
        <span id="vm-connection-name" class="text-[9px] text-gh-muted truncate">no connection</span>
      </div>
      <div class="flex items-center gap-2">
        <span id="desktop-driver" class="text-[9px] text-gh-muted" data-driver="none">no driver</span>
        <button id="vm-mode-toggle" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] hover:border-gh-accent">View only</button>
        <span id="desktop-status" class="text-[10px] text-gh-muted">offline</span>
      </div>
    </div>

    <div id="vm-menu" class="pane-header flex flex-col items-stretch gap-1.5 shrink-0">
      <div class="flex items-center gap-1.5 flex-wrap">
        <span class="text-[9px] uppercase tracking-wider text-gh-muted">Kind</span>
        <button type="button" data-vm-kind="docker" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] text-gh-muted">Docker</button>
        <button type="button" data-vm-kind="vm" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] text-gh-muted">VM</button>
        <button type="button" data-vm-kind="vnc" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] text-gh-muted">VNC</button>
        <button id="vm-new" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] hover:border-gh-accent">+ New</button>
      </div>
      <div id="vm-connections" class="flex items-center gap-1.5 flex-wrap min-h-[24px]"></div>
      <div id="vm-form" class="hidden flex items-center gap-1.5 flex-wrap">
        <input id="vm-label" type="text" maxlength="64" placeholder="connection name" class="bg-gh-bg border border-gh-border rounded px-1.5 py-0.5 text-[9px] w-36" />
        <input id="vm-purpose" type="text" maxlength="80" placeholder="purpose / profile" class="bg-gh-bg border border-gh-border rounded px-1.5 py-0.5 text-[9px] w-44" />
        <input id="vm-workdir" type="text" maxlength="160" placeholder="working dir (optional)" class="bg-gh-bg border border-gh-border rounded px-1.5 py-0.5 text-[9px] w-52" />
        <button id="vm-save" type="button" class="px-1.5 py-0.5 rounded border border-gh-accent bg-gh-accent/10 text-[9px] text-gh-accent">Save</button>
        <button id="vm-cancel" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] text-gh-muted">Cancel</button>
        <span id="vm-injection" class="text-[9px] text-gh-muted">Managed container: repo/workdir and env profile can be injected by the daemon.</span>
      </div>
      <div class="flex items-center gap-1.5 flex-wrap">
        <button id="vm-connect" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] hover:border-gh-green">Connect</button>
        <button id="vm-host" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] hover:border-gh-accent" title="Return the terminal to your host shell">Host shell</button>
        <button id="vm-edit" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] hover:border-gh-accent">Edit</button>
        <button id="vm-delete" type="button" class="hidden px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] text-gh-coral hover:border-gh-coral">Delete</button>
        <button id="desktop-attach" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] hover:border-gh-accent">Attach</button>
        <button id="desktop-take-control" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-bg text-[9px] hover:border-gh-purple">Take control</button>
        <select id="desktop-sandbox-select" aria-label="Desktop sandbox" class="bg-gh-bg border border-gh-border rounded px-1 py-0.5 text-[9px] text-gh-text max-w-[220px]"></select>
      </div>
    </div>

    <div id="desktop-screen" class="flex-1 min-h-0 relative overflow-hidden flex items-center justify-center">
      <div id="desktop-placeholder" class="text-center text-[11px] text-gh-muted px-4"></div>
      <div id="vm-view-overlay" class="hidden absolute bottom-2 left-1/2 -translate-x-1/2 bg-black/70 text-gh-text text-[9px] px-2 py-1 rounded">View only — switch to Control to interact</div>
    </div>

    <div class="pane-header shrink-0 text-[9px] text-gh-muted flex items-center gap-2">
      <span>Human input always takes priority over the AI driver.</span>
      <button id="desktop-release" type="button" class="ml-2 underline decoration-dotted hover:text-gh-text">Let AI drive</button>
      <span id="desktop-seat" class="ml-auto"></span>
    </div>
    <div class="pane-header shrink-0 text-[9px] text-gh-muted flex items-center gap-2">
      <input id="desktop-snapshot-name" type="text" maxlength="64" placeholder="snapshot name"
        class="bg-gh-bg border border-gh-border rounded px-1.5 py-0.5 w-32" aria-label="Snapshot name" />
      <button id="desktop-snapshot" type="button" class="underline decoration-dotted hover:text-gh-text">Snapshot</button>
      <button id="desktop-restore" type="button" class="underline decoration-dotted hover:text-gh-text">Restore</button>
      <button id="desktop-detach" type="button" class="underline decoration-dotted hover:text-gh-text">Detach</button>
      <span class="ml-auto">Snapshots stay in the configured shared directory.</span>
    </div>
  </section>`;

const KINDS: readonly VmConnectionKind[] = ['docker', 'vm', 'vnc'];

function kindLabel(kind: VmConnectionKind): string {
  if (kind === 'docker') return 'Docker';
  if (kind === 'vm') return 'VM';
  return 'VNC';
}

function injectionNote(kind: VmConnectionKind): string {
  if (kind === 'docker') return 'Managed container: repo/workdir and env profile can be injected by the daemon.';
  if (kind === 'vm') return 'Managed VM: context injection depends on the daemon VM adapter.';
  return 'VNC control (visual): display/control only; context is scoped for AI/computer-use.';
}

function setStatus(root: HTMLElement, message: string, isError = false): void {
  const status = root.querySelector<HTMLElement>('#desktop-status');
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('text-gh-coral', isError);
  status.classList.toggle('text-gh-muted', !isError);
}

function setDriver(root: HTMLElement | null, driver: string): void {
  if (!root) return;
  const badge = root.querySelector<HTMLElement>('#desktop-driver');
  if (!badge) return;
  badge.dataset.driver = driver;
  badge.textContent = driver === 'ai' ? '◈ AI driving' : driver === 'human' ? '● you are driving' : 'no driver';
}

function showPlaceholder(root: HTMLElement, message: string): void {
  const screen = root.querySelector<HTMLElement>('#desktop-screen');
  if (!screen) return;
  let placeholder = root.querySelector<HTMLElement>('#desktop-placeholder');
  if (!placeholder) {
    placeholder = document.createElement('div');
    placeholder.id = 'desktop-placeholder';
    placeholder.className = 'text-center text-[11px] text-gh-muted px-4';
  }
  screen.replaceChildren(placeholder);
  placeholder.textContent = message;
}

let activeFramebuffer: Framebuffer | null = null;

async function mountSandbox(root: HTMLElement, sandbox: DesktopSandbox): Promise<void> {
  const screen = root.querySelector<HTMLElement>('#desktop-screen');
  if (!screen) return;
  const frame = document.createElement('div');
  frame.id = 'desktop-frame';
  frame.className = 'w-full h-full bg-black';
  frame.dataset.sandbox = sandbox.id;
  frame.dataset.proxy = sandbox.proxyUrl;
  frame.dataset.assets = sandbox.assetPath;
  screen.replaceChildren(frame);
  const overlay = root.querySelector<HTMLElement>('#vm-view-overlay');
  if (overlay) screen.appendChild(overlay);
  const seat = root.querySelector<HTMLElement>('#desktop-seat');
  if (seat) seat.textContent = `seat ${sandbox.seat}`;
  setStatus(root, `${sandbox.id} · ${sandbox.status}`);
  try {
    activeFramebuffer?.disconnect();
    activeFramebuffer = await attachFramebuffer(frame, sandbox.proxyUrl);
    events.emit('desktop:frame', { id: sandbox.id, assets: sandbox.assetPath, proxy: sandbox.proxyUrl });
  } catch {
    activeFramebuffer = null;
    showPlaceholder(root, 'Framebuffer unavailable — check the daemon desktop capability');
    setStatus(root, 'framebuffer unavailable', true);
    events.emit('desktop:disconnected', { reason: 'framebuffer' });
  }
}

let takeoverSubscribed = false;

function sandboxLabel(sandbox: DesktopSandbox): string {
  const kind = sandbox.kind ? ` · ${sandbox.kind}` : '';
  const driver = sandbox.driver ? ` · ${sandbox.driver}` : '';
  return `${sandbox.seat || sandbox.id}${kind} · ${sandbox.status}${driver}`;
}

function populateSandboxes(root: HTMLElement, sandboxes: DesktopSandbox[]): void {
  const selector = root.querySelector<HTMLSelectElement>('#desktop-sandbox-select');
  if (!selector) return;
  selector.replaceChildren();
  sandboxes.forEach(sandbox => {
    const option = document.createElement('option');
    option.value = sandbox.id;
    option.textContent = sandboxLabel(sandbox);
    selector.appendChild(option);
  });
  const attached = root.querySelector<HTMLElement>('#desktop-frame')?.dataset.sandbox;
  if (attached && sandboxes.some(sandbox => sandbox.id === attached)) selector.value = attached;
  selector.classList.toggle('hidden', sandboxes.length <= 1);
}

/** Registered as `vm`: the daemon noVNC sandbox with saved connections (mobile parity). */
export function createVm(_ctx: ViewContext): HTMLElement {
  const element = document.createElement('section');
  element.dataset.view = 'vm';
  element.innerHTML = vmMarkup;

  const client = getDesktopClient();
  const cfg = currentConfig().desktop;
  let connections = loadVmConnections();
  let activeId: string | null = sortVmConnections(connections)[0]?.id ?? null;
  let kind: VmConnectionKind = connections.find(item => item.id === activeId)?.kind ?? 'docker';
  let editing = false;
  let controlMode: 'control' | 'view' = 'control';

  const active = (): VmConnection | null => connections.find(item => item.id === activeId) ?? null;
  const attachedId = (): string | undefined => element.querySelector<HTMLElement>('#desktop-frame')?.dataset.sandbox;
  const snapshotName = (): string => element.querySelector<HTMLInputElement>('#desktop-snapshot-name')?.value.trim() || '';

  const persist = (): void => {
    connections = sortVmConnections(connections);
    saveVmConnections(connections);
  };

  function renderMenu(): void {
    element.querySelectorAll<HTMLElement>('[data-vm-kind]').forEach(button => {
      const selected = button.dataset.vmKind === kind;
      button.classList.toggle('border-gh-accent', selected);
      button.classList.toggle('text-gh-accent', selected);
      button.classList.toggle('text-gh-muted', !selected);
    });
    const list = element.querySelector<HTMLElement>('#vm-connections');
    if (list) {
      const visible = connections.filter(connection => connection.kind === kind);
      list.innerHTML = visible.length
        ? visible.map(connection => `<button type="button" data-vm-connection="${escapeHtml(connection.id)}" class="px-1.5 py-0.5 rounded border ${connection.id === activeId ? 'border-gh-accent text-gh-accent' : 'border-gh-border text-gh-muted'} bg-gh-bg text-[9px] truncate max-w-[180px]">${escapeHtml(connection.label)}</button>`).join('')
        : `<span class="text-[9px] text-gh-muted">No saved ${kindLabel(kind)} connections</span>`;
    }
    const name = element.querySelector<HTMLElement>('#vm-connection-name');
    if (name) name.textContent = active()?.label ?? 'no connection';
    const form = element.querySelector<HTMLElement>('#vm-form');
    form?.classList.toggle('hidden', !editing);
    const deleteButton = element.querySelector<HTMLElement>('#vm-delete');
    deleteButton?.classList.toggle('hidden', !active() || editing);
    const injection = element.querySelector<HTMLElement>('#vm-injection');
    if (injection) injection.textContent = injectionNote(kind);
    if (!active()) {
      const label = element.querySelector<HTMLInputElement>('#vm-label');
      const purpose = element.querySelector<HTMLInputElement>('#vm-purpose');
      const workdir = element.querySelector<HTMLInputElement>('#vm-workdir');
      if (editing && label && !label.value) label.value = '';
      if (editing && purpose && !purpose.value) purpose.value = defaultPurpose(kind);
      if (editing && workdir && workdir.value === '') workdir.placeholder = 'working dir (optional)';
    }
  }

  function openForm(connection: VmConnection | null): void {
    editing = true;
    const label = element.querySelector<HTMLInputElement>('#vm-label');
    const purpose = element.querySelector<HTMLInputElement>('#vm-purpose');
    const workdir = element.querySelector<HTMLInputElement>('#vm-workdir');
    if (label) label.value = connection?.label ?? '';
    if (purpose) purpose.value = connection?.purpose ?? defaultPurpose(kind);
    if (workdir) workdir.value = connection?.workdir ?? '';
    renderMenu();
  }

  function saveForm(): boolean {
    const label = element.querySelector<HTMLInputElement>('#vm-label')?.value.trim() || '';
    if (!label) {
      setStatus(element, 'name the connection first', true);
      return false;
    }
    const purpose = element.querySelector<HTMLInputElement>('#vm-purpose')?.value.trim() || defaultPurpose(kind);
    const workdir = element.querySelector<HTMLInputElement>('#vm-workdir')?.value.trim() || undefined;
    const current = active();
    const next = createVmConnection({
      id: current?.id,
      label,
      kind,
      purpose,
      workdir,
      createdAt: current?.createdAt,
    });
    if (!next) return false;
    connections = upsertVmConnection(connections, next);
    activeId = next.id;
    editing = false;
    persist();
    renderMenu();
    void saveVmConnection(next).then(saved => {
      if (!saved || saved.id === next.id) return;
      connections = connections.map(item => item.id === next.id ? { ...item, id: saved.id } : item);
      if (activeId === next.id) activeId = saved.id;
      persist();
      if (element.isConnected) renderMenu();
    });
    return true;
  }

  const mount = (sandbox: DesktopSandbox): void => {
    void mountSandbox(element, sandbox);
    events.emit('desktop:connected', { id: sandbox.id });
  };

  const listSandboxes = (attachFirst: boolean): void => {
    void client.sandboxes(activeId ?? undefined).then(sandboxes => {
      if (!element.isConnected) return;
      if (sandboxes.length === 0) {
        activeFramebuffer?.disconnect();
        activeFramebuffer = null;
        showPlaceholder(element, 'No sandboxes configured — set config/desktop.json and enable the capability');
        setStatus(element, 'no sandboxes');
        events.emit('desktop:disconnected', { reason: 'no-sandboxes' });
        return;
      }
      populateSandboxes(element, sandboxes);
      if (!attachFirst) return;
      const preferred = element.querySelector<HTMLSelectElement>('#desktop-sandbox-select')?.value;
      const sandbox = sandboxes.find(item => item.id === preferred) || sandboxes[0];
      mount(sandbox);
    }).catch(() => {
      setStatus(element, 'sandbox list failed', true);
      events.emit('desktop:disconnected', { reason: 'error' });
    });
  };

  const connect = (): void => {
    if (editing && !saveForm()) return;
    const connection = active();
    if (!connection) {
      openForm(null);
      return;
    }
    setStatus(element, `connecting ${connection.label}…`);
    if (connection.kind === 'vm') {
      void saveVmConnection(connection).then(saved => {
        const id = saved?.id ?? connection.id;
        return connectVm(id).then(target => {
          if (!target) throw new Error('VM could not be started');
          events.emit('vm:active', target);
          const daemonBase = getDaemonRuntime().baseUrl.replace(/\/+$/, '').replace(/^http/, 'ws');
          const proxyUrl = `${daemonBase}/ws/vm/${encodeURIComponent(id)}`;
          mountSandbox(element, {
            id: connection.id,
            status: 'running',
            seat: target.externalName,
            vncUrl: '',
            proxyUrl,
            assetPath: './novnc/',
            driver: null,
            kind: 'vm',
          });
          setStatus(element, `${target.externalName} · ${target.state}`);
          return undefined;
        });
      }).catch(error => setStatus(element, error instanceof Error ? error.message : 'connect failed', true));
      return;
    }
    if (connection.kind === 'docker') {
      void saveVmConnection(connection).then(saved => {
        const id = saved?.id ?? connection.id;
        return connectVm(id).then(target => {
          if (!target) throw new Error('sandbox unavailable; run sbx login in your host shell');
          setStatus(element, `${target.externalName} · ${target.state}`);
          showPlaceholder(element, `${connection.label} is active — use the terminal to work inside it`);
          events.emit('vm:active', target);
          return undefined;
        });
      }).catch(error => setStatus(element, error instanceof Error ? error.message : 'connect failed', true));
      return;
    }
    void client.connect({
      connectionId: connection.id,
      kind: connection.kind,
      purpose: connection.purpose,
      workspace: 'vm',
      ...(connection.workdir ? { directory: connection.workdir } : {}),
    }).then(sandbox => {
      if (sandbox) {
        connections = markVmConnectionUsed(connections, connection.id);
        persist();
        renderMenu();
        mount(sandbox);
        return;
      }
      return client.sandboxes(connection.id).then(list => {
        const fallback = list[0];
        if (fallback) {
          connections = markVmConnectionUsed(connections, connection.id);
          persist();
          renderMenu();
          mount(fallback);
        } else {
          setStatus(element, 'no sandbox available', true);
        }
      });
    }).catch(() => setStatus(element, 'connect failed', true));
  };

  if (!client.status().available) {
    showPlaceholder(element, cfg?.ui?.placeholder || 'VM sandbox offline — enable the desktop capability to attach');
    setStatus(element, 'offline');
  }

  const screen = element.querySelector<HTMLElement>('#desktop-screen')!;
  const onHumanInput = () => {
    const frame = element.querySelector<HTMLElement>('#desktop-frame');
    if (!frame?.dataset.sandbox) return;
    void humanTakeover(frame.dataset.sandbox).then(() => setDriver(element, 'human'));
  };
  screen.addEventListener('pointerdown', onHumanInput);
  screen.addEventListener('keydown', onHumanInput);

  element.querySelector<HTMLElement>('#vm-mode-toggle')?.addEventListener('click', () => {
    controlMode = controlMode === 'control' ? 'view' : 'control';
    const toggle = element.querySelector<HTMLElement>('#vm-mode-toggle');
    if (toggle) toggle.textContent = controlMode === 'control' ? 'View only' : 'Control';
    screen.style.pointerEvents = controlMode === 'control' ? 'auto' : 'none';
    element.querySelector<HTMLElement>('#vm-view-overlay')?.classList.toggle('hidden', controlMode === 'control');
  });

  element.querySelectorAll<HTMLElement>('[data-vm-kind]').forEach(button => {
    button.addEventListener('click', () => {
      kind = (button.dataset.vmKind as VmConnectionKind) || 'docker';
      const first = sortVmConnections(connections).find(connection => connection.kind === kind);
      activeId = first?.id ?? null;
      if (editing) openForm(null);
      else renderMenu();
    });
  });

  element.querySelector<HTMLElement>('#vm-new')?.addEventListener('click', () => openForm(null));
  element.querySelector<HTMLElement>('#vm-edit')?.addEventListener('click', () => openForm(active()));
  element.querySelector<HTMLElement>('#vm-save')?.addEventListener('click', () => { saveForm(); });
  element.querySelector<HTMLElement>('#vm-cancel')?.addEventListener('click', () => { editing = false; renderMenu(); });
  element.querySelector<HTMLElement>('#vm-connect')?.addEventListener('click', connect);
  element.querySelector<HTMLElement>('#vm-host')?.addEventListener('click', () => {
    if (activeId) void detachVm(activeId);
    showPlaceholder(element, 'Host shell — the terminal is back on vmfarm');
    setStatus(element, 'host shell');
    events.emit('vm:active', { runtime: 'host' });
  });
  element.querySelector<HTMLElement>('#vm-connections')?.addEventListener('click', event => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-vm-connection]');
    if (!target) return;
    activeId = target.dataset.vmConnection!;
    renderMenu();
    connect();
  });
  element.querySelector<HTMLElement>('#vm-delete')?.addEventListener('click', () => {
    const connection = active();
    if (!connection) return;
    void deleteVmConnection(connection.id);
    connections = removeVmConnection(connections, connection.id);
    activeId = sortVmConnections(connections).find(item => item.kind === kind)?.id ?? null;
    editing = false;
    persist();
    renderMenu();
    showPlaceholder(element, 'Connection removed');
    setStatus(element, 'connection deleted');
  });

  const release = element.querySelector<HTMLElement>('#desktop-release');
  release?.addEventListener('click', () => {
    const id = attachedId();
    if (!id) return;
    void client.driver(id, 'ai').then(next => {
      if (next) {
        setDriver(element, next);
        return;
      }
      void releaseDriver(id).then(done => { if (done) setDriver(element, 'none'); });
    });
  });

  element.querySelector<HTMLElement>('#desktop-snapshot')?.addEventListener('click', () => {
    const id = attachedId();
    const name = snapshotName();
    if (!id || !name) {
      setStatus(element, 'name a snapshot first', true);
      return;
    }
    void client.snapshot(id, name).then(ok => setStatus(element, ok ? `snapshot ${name} saved` : 'snapshot failed', !ok));
  });

  element.querySelector<HTMLElement>('#desktop-restore')?.addEventListener('click', () => {
    const id = attachedId();
    const name = snapshotName();
    if (!id || !name) {
      setStatus(element, 'name a snapshot first', true);
      return;
    }
    void client.restore(id, name).then(ok => setStatus(element, ok ? `snapshot ${name} restored` : 'restore failed', !ok));
  });

  element.querySelector<HTMLElement>('#desktop-detach')?.addEventListener('click', () => {
    if ((active()?.kind === 'docker' || active()?.kind === 'vm') && activeId) {
      void detachVm(activeId).then(ok => {
        if (!ok) {
          setStatus(element, 'detach failed', true);
          return;
        }
        showPlaceholder(element, 'Sandbox stopped — detached');
        setStatus(element, 'detached');
        events.emit('vm:active', { runtime: 'host' });
      });
      return;
    }
    const id = attachedId();
    if (!id) {
      setStatus(element, 'no sandbox attached', true);
      return;
    }
    void client.detach(id).then(ok => {
      if (!ok) {
        setStatus(element, 'detach failed', true);
        return;
      }
      activeFramebuffer?.disconnect();
      activeFramebuffer = null;
      showPlaceholder(element, 'Sandbox detached — this seat is no longer attached');
      setStatus(element, `${id} detached`);
      events.emit('desktop:disconnected', { reason: 'detach' });
    });
  });

  if (!takeoverSubscribed) {
    takeoverSubscribed = true;
    events.on('desktop:input-mode', payload => {
      const detail = payload as { driver?: 'human' | 'ai' | null } | undefined;
      if (detail && 'driver' in detail) setDriver(document.querySelector<HTMLElement>('#view-vm-workspace') || null, detail.driver || 'none');
    });
  }

  element.querySelector<HTMLButtonElement>('#desktop-attach')?.addEventListener('click', () => {
    const id = element.querySelector<HTMLSelectElement>('#desktop-sandbox-select')?.value;
    void client.sandboxes(activeId ?? undefined).then(sandboxes => {
      const sandbox = sandboxes.find(item => item.id === id) || sandboxes[0];
      if (!sandbox) {
        setStatus(element, 'no sandbox to attach', true);
        return;
      }
      mount(sandbox);
    });
  });

  element.querySelector<HTMLButtonElement>('#desktop-take-control')?.addEventListener('click', () => {
    const id = attachedId();
    if (!id) {
      setStatus(element, 'attach a sandbox first', true);
      return;
    }
    void client.driver(id, 'human').then(next => {
      if (next === 'human') {
        setDriver(element, 'human');
        setStatus(element, `${id} · you are driving`);
        return;
      }
      return humanTakeover(id).then(done => {
        setDriver(element, done ? 'human' : 'none');
        setStatus(element, done ? `${id} · you are driving` : 'take control failed', !done);
      });
    });
  });

  renderMenu();
  const userSurface = document.documentElement.dataset.role === 'user';
  void listVmConnections().then(list => {
    if (!element.isConnected || list.length === 0) return;
    connections = list.map(item => ({
      id: item.id,
      label: item.label,
      kind: item.kind,
      purpose: item.purpose,
      workdir: item.workdir || undefined,
      createdAt: 0,
    }));
    saveVmConnections(connections);
    renderMenu();
  });
  void fetchVmActive().then(state => {
    if (!element.isConnected || !state?.target) return;
    activeId = state.target.connectionId;
    renderMenu();
    showPlaceholder(element, `Active: ${state.target.externalName || state.target.connectionId} — use the terminal`);
  });
  if (!userSurface && client.status().available) {
    listSandboxes(active() === null);
    // The shell mounts this view before the daemon probe resolves.
    events.on('daemon:ready', () => {
      if (element.isConnected) listSandboxes(false);
    });
  }

  return element;
}
