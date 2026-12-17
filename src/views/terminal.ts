import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { terminalPaneMarkup } from './markup.ts';
import { REPOSITORIES } from '../data/repositories.ts';
import { getActiveTree, getRepoRegistry } from '../data/repo-store.ts';
import { getPtyProvider, type PtyProvider } from '../data/pty.ts';
import { isCockpitCommand, updateCommandLine } from '../data/pty-commands.ts';
import { events, state } from '../state.ts';
import type { ViewContext } from '../types.ts';

const ANSI = /\x1b\[[0-9;]*m/g;

// The live terminal is a singleton across workspace switches. Keep a handle on
// its output/input so cross-view lines and smoke hooks reach the mounted xterm
// rather than the removed simulated DOM.
let activeTermOutput: ((text: string) => void) | null = null;
let activeTermInput: ((data: string) => void) | null = null;
let activeTermText: (() => string) | null = null;
let activeLiveMounts = 0;
let activeSession: { run(command: string, label: string): void } | null = null;
let pendingCommand: { command: string, label: string } | null = null;

type Writer = (text: string, cls?: string) => void;

/** Launch a monitor in the live terminal, or queue it until the view mounts. */
export function requestTerminalCommand(command: string, label: string): void {
  if (activeSession) {
    activeSession.run(command, label);
    return;
  }
  if (!getPtyProvider().status().live) {
    appendTerminalLine(`[monitor] daemon offline — cannot start ${label}`, 'text-gh-coral');
    return;
  }
  pendingCommand = { command, label };
}

function cockpitCommand(raw: string, ctx: ViewContext, write: Writer, clear: () => void): void {
  const command = raw.trim();
  const [verb, ...rest] = command.split(/\s+/);
  const arg = rest.join(' ');
  write(`raxxar@rls:${state.cwd}$ ${command}`, 'text-gh-muted');
  switch (verb.toLowerCase()) {
    case 'help':
      write('commands: help, ls, cd <repo>, clear, studio, vm (noVNC), desktop (Collabora), graph 2d|3d, focus <path|name> (shell commands pass through when the PTY is live)', 'text-gh-accent');
      break;
    case 'ls':
      write(getActiveTree().map(item => item.name + (item.type === 'folder' ? '/' : '')).join('   '));
      break;
    case 'cd': {
      const target = arg.replace(/^~\//, '').replace(/\/$/, '');
      if (getRepoRegistry().some(repo => repo.id === target) || REPOSITORIES[target]) events.emit('repo:switch', target);
      else write(`cd: no such repo: ${arg}`, 'text-gh-coral');
      break;
    }
    case 'clear':
      clear();
      break;
    case 'studio':
    case 'vm':
    case 'desktop':
      ctx.setWorkspace(verb.toLowerCase());
      break;
    case 'graph':
      ctx.setWorkspace('cockpit');
      events.emit('graph:mode', arg === '3d' ? '3d' : '2d');
      break;
    case 'focus': {
      const needle = arg.toLowerCase();
      const node = state.nodes.find(item => (item.path || item.label).toLowerCase() === needle) ||
        (needle.includes('/') ? undefined : state.nodes.find(item => item.label.toLowerCase() === needle));
      if (node) {
        events.emit('file:focus', node.path || node.label);
        ctx.setWorkspace('cockpit');
        write(`[focus] ${node.label}`, 'text-gh-purple');
      } else write(`focus: unknown file ${arg}`, 'text-gh-coral');
      break;
    }
  }
}

/** Test hook: feed keystrokes to the mounted live terminal, character by character. */
export function terminalSend(data: string): void {
  if (!activeTermInput) return;
  for (const char of data) activeTermInput(char);
}

/** Test hook: the visible lines of the mounted live terminal, or '' when offline. */
export function terminalText(): string {
  return activeTermText?.() ?? '';
}

/** Test hook: number of live terminals still attached; must be 1 after remounts. */
export function terminalLiveCount(): number {
  return activeLiveMounts;
}

export function appendTerminalLine(text: string, cls = 'text-gh-text'): void {
  if (activeTermOutput) {
    activeTermOutput(text);
    return;
  }
  const history = document.getElementById('terminal-history');
  if (!history) return;
  const line = document.createElement('div');
  line.className = cls;
  line.textContent = text;
  history.appendChild(line);
  const scroll = document.getElementById('terminal-scroll');
  if (scroll) scroll.scrollTop = scroll.scrollHeight;
}

function mountSimulated(element: HTMLElement, ctx: ViewContext): void {
  const input = element.querySelector<HTMLInputElement>('#terminal-input')!;
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    const value = input.value.trim();
    if (!value) return;
    cockpitCommand(value, ctx, appendTerminalLine, () => {
      const history = element.querySelector('#terminal-history');
      if (history) history.innerHTML = '';
    });
    input.value = '';
  });
  element.querySelector('#btn-clear-term')!.addEventListener('click', () => {
    const history = element.querySelector('#terminal-history');
    if (history) history.innerHTML = '';
  });
}

function mountLive(element: HTMLElement, pty: PtyProvider, ctx: ViewContext): void {
  if (element.dataset.live === 'true') return;
  element.dataset.live = 'true';
  const scroll = element.querySelector<HTMLElement>('#terminal-scroll')!;
  scroll.replaceChildren();
  scroll.classList.remove('p-2.5', 'space-y-1');
  const host = document.createElement('div');
  host.id = 'terminal-xterm';
  host.className = 'w-full h-full';
  scroll.appendChild(host);

  const term = new Terminal({
    fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    fontSize: 11,
    lineHeight: 1.35,
    cursorBlink: true,
    convertEol: true,
    theme: { background: '#0d1117', foreground: '#c9d1d9', cursor: '#3fb950' },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  const fitNow = () => {
    try { fit.fit(); pty.resize(Math.max(term.cols, 20), Math.max(term.rows, 6)); } catch { /* hidden pane */ }
  };
  fitNow();

  const output = (text: string) => term.writeln(text.replace(ANSI, ''));
  activeTermOutput = output;
  const termText = (): string => {
    const buffer = term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buffer.length; i += 1) lines.push(buffer.getLine(i)?.translateToString(true) ?? '');
    return lines.join('\n');
  };
  activeTermText = termText;
  const badge = element.querySelector<HTMLElement>('#term-cwd-badge');
  let monitorLabel: string | null = null;
  const unsubscribe: Array<() => void> = [
    pty.onData(bytes => term.write(bytes)),
  ];
  // Start from a real repo root: state.cwd can be a seeded label such as
  // '~/home' or 'agx64:/srv/docs', which the daemon cannot resolve.
  const activeRepo = getRepoRegistry().find(repo => repo.id === state.repo) ?? getRepoRegistry()[0];
  const shellCwd = activeRepo?.root ?? state.cwd;
  pty.start(shellCwd, Math.max(term.cols, 20), Math.max(term.rows, 6));

  const session = {
    run(command: string, label: string) {
      monitorLabel = label;
      if (badge) badge.textContent = label;
      // Replace the singleton shell so the monitor owns the drawer; the
      // provider queues the command until the new socket is open.
      pty.restart(shellCwd, Math.max(term.cols, 20), Math.max(term.rows, 6));
      term.clear();
      term.write(`\r\n\x1b[38;5;214m[monitor] ${label}\x1b[0m\r\n`);
      pty.write(`${command}\n`);
    },
  };
  activeSession = session;

  unsubscribe.push(pty.onExit(code => {
    term.writeln(`\r\n[shell exited ${code}]`);
    if (monitorLabel) {
      monitorLabel = null;
      if (badge) badge.textContent = state.cwd;
    }
  }));
  unsubscribe.push(pty.onCwd(cwd => {
    if (badge && !monitorLabel) badge.textContent = cwd;
    if (monitorLabel) return;
    const match = getRepoRegistry().find(repo => cwd === repo.cwd || cwd === repo.root ||
      cwd.startsWith(repo.root + '/'));
    if (match && match.id !== state.repo) events.emit('repo:switch', match.id);
  }));

  if (pendingCommand) {
    const next = pendingCommand;
    pendingCommand = null;
    queueMicrotask(() => session.run(next.command, next.label));
  }

  const offRepoSwitch = events.on('repo:switch', payload => {
    const id = String(payload ?? '');
    const repo = getRepoRegistry().find(item => item.id === id);
    if (repo) pty.write(`cd ${JSON.stringify(repo.root)}\n`);
  });
  const offVmActive = events.on('vm:active', () => {
    // The active Host/sbx/VM target changed: reopen the singleton shell so the
    // daemon resolves the new target on the start message.
    pty.restart(shellCwd, Math.max(term.cols, 20), Math.max(term.rows, 6));
    term.clear();
    term.writeln('\x1b[32m[target changed]\x1b[0m');
  });
  element.querySelector('#btn-clear-term')!.addEventListener('click', () => term.clear());

  // Intercept cockpit verbs at the input layer; every other line, pipe and
  // ANSI-producing command goes to the real shell untouched.
  let line = '';
  const handleData = (data: string) => {
    if (data === '\r') {
      const command = line.trim();
      line = '';
      // A monitor session is a remote shell: every line reaches it verbatim.
      if (!monitorLabel && isCockpitCommand(command)) {
        // Readline already buffered and echoed these keystrokes. Kill that
        // pending line and submit it empty, otherwise the next real command
        // would append to the stale input (e.g. "help" + "echo hi").
        pty.write('\x15'); // unix-line-discard: clear the shell's line buffer
        pty.write('\r');   // submit the empty line so bash redraws a fresh prompt
        term.write('\r\n');
        cockpitCommand(command, ctx, output, () => term.clear());
        return;
      }
    } else {
      line = updateCommandLine(line, data);
    }
    pty.write(data);
  };
  term.onData(handleData);
  activeTermInput = handleData;

  const observer = new ResizeObserver(fitNow);
  observer.observe(host);
  // The provider is a shared singleton: keep the shell alive across workspace
  // switches and only detach this terminal's subscriptions on unmount. Closing
  // it here could kill a shell a freshly mounted terminal just opened.
  let disposed = false;
  let lifecycle: MutationObserver | null = null;
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    activeLiveMounts -= 1;
    lifecycle?.disconnect();
    observer.disconnect();
    offRepoSwitch();
    offVmActive();
    unsubscribe.forEach(off => off());
    if (activeTermOutput === output) activeTermOutput = null;
    if (activeTermText === termText) activeTermText = null;
    if (activeTermInput === handleData) activeTermInput = null;
    if (activeSession === session) activeSession = null;
    term.dispose();
  };
  activeLiveMounts += 1;
  // renderChild returns the element before the splitter attaches it, so defer
  // one microtask. Observe the direct child of #pane-center (centerBody):
  // workspace switches call centerBody.replaceChildren(), which detaches the
  // whole split. Watching the leaf parent misses that swap entirely.
  queueMicrotask(() => {
    if (!element.isConnected) { cleanup(); return; }
    const center = element.closest('#pane-center');
    let target: HTMLElement | null = null;
    if (center) {
      target = element;
      while (target.parentElement && target.parentElement !== center) target = target.parentElement;
      if (target.parentElement !== center) target = null;
    }
    // Outside the shell there is no centerBody; observe the document instead
    // so detachment is still caught (xterm DOM writes also wake the callback,
    // but the isConnected guard makes those harmless).
    const observed = target ?? document.body;
    lifecycle = new MutationObserver(() => {
      if (element.isConnected) return;
      cleanup();
    });
    lifecycle.observe(observed, { childList: true, subtree: observed === document.body });
    if (!element.isConnected) cleanup();
  });
  term.writeln('\x1b[32mRLS live shell\x1b[0m — cockpit verbs are intercepted; everything else runs in bash.');
}

export function createTerminal(ctx: ViewContext): HTMLElement {
  const element = document.createElement('section');
  element.id = 'pane-terminal';
  element.dataset.view = 'terminal';
  element.innerHTML = terminalPaneMarkup;

  const pty = getPtyProvider();
  if (pty.status().available) {
    mountLive(element, pty, ctx);
    return element;
  }
  mountSimulated(element, ctx);
  document.addEventListener('pty:status', () => {
    if (!element.isConnected) return;
    const live = getPtyProvider();
    if (live.status().available) mountLive(element, live, ctx);
  }, { once: true });
  return element;
}
