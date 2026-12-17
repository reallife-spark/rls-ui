import './styles/main.css';
import { mountAdminPanel } from './admin.ts';
import { ensureAuthenticated } from './auth.ts';
import { createShell, type Shell } from './shell.ts';
import {
  SimulatedTelemetryProvider,
  TelemetryFacade,
  createTelemetryProvider,
  type ClusterSample,
  type TelemetryStatus,
} from './data/telemetry.ts';
import { createDaemonClient, resolveDaemonConfig, type DaemonStatus } from './data/daemon.ts';
import { setDaemonRuntime } from './data/daemon-runtime.ts';
import {
  createCollaborationClient, getCollaborationClient, setCollaborationClient,
} from './data/collaboration-client.ts';
import { createDesktopClient, getDesktopClient, setDesktopClient } from './data/desktop-client.ts';
import { createVisualSeatClient, setVisualSeatClient } from './data/visual-seat-client.ts';
import { getRepoRegistry } from './data/repo-store.ts';
import { createGraphProvider, setGraphProvider } from './data/graph-provider.ts';
import { createOpenCodeProvider, getOpenCodeProvider, setOpenCodeProvider } from './data/opencode-client.ts';
import {
  createOfficeClient,
  getOfficeClient,
  setOfficeClient,
  type OfficeStatus,
  type OfficeWriteAction,
  type OfficeWriteOptions,
  type OfficeWriteResult,
} from './data/office-client.ts';
import { createPtyProvider, getPtyProvider, setPtyProvider, type PtyStatus } from './data/pty.ts';
import { createStudioFileProvider, setStudioFileProvider } from './data/studio-files.ts';
import { applyStarmapFixture, project } from './data/graph-data.ts';
import { starmapDiagnostics } from './views/graph.ts';
import { terminalLiveCount, terminalSend, terminalText } from './views/terminal.ts';
import { studioEdit, studioStatus } from './views/studio.ts';
import { runOpenCodePrompt } from './views/opencode.ts';
import { initRepoProvider, refreshActiveTree, refreshGraphFor, switchRepository } from './views/file-explorer.ts';
import { currentConfig } from './persistence.ts';
import { events, state } from './state.ts';
import { initTheme, applyGlassesProfile } from './ui/theme.ts';
import { closeVoice, configureVoice, voiceInput, voiceOutput, voiceStatus } from './data/voice.ts';
import { notify, type NotificationCategory } from './data/desktop-notifications.ts';

interface RlsApi {
  workspace(): string;
  setWorkspace(name: string): void;
  setThemeOverride(tokens: Record<string, string>): void;
  resetOverrides(): void;
  daemon(): DaemonStatus;
  opencode(): { live: boolean; sessionID: string | null; lastDecision: string | null };
  prompt(text: string): void;
  office(): OfficeStatus;
  officeWrite(action: OfficeWriteAction, name: string, text: string, options?: OfficeWriteOptions): Promise<OfficeWriteResult>;
  collaboration(): { available: boolean };
  desktop(): { available: boolean };
  pty(): PtyStatus;
  studio(): ReturnType<typeof studioStatus>;
  studioEdit(text: string): void;
  telemetry(): TelemetryStatus;
  telemetrySamples(): ClusterSample[];
  telemetryDrop(): void;
  terminalText(): string;
  terminalSend(data: string): void;
  terminalLiveCount(): number;
  camera(): { x: number; y: number; zoom: number; rotX: number; rotY: number };
  graph(): {
    mode: '2d' | '3d';
    selectedNode: number | null;
    draggingNode: boolean;
    orbiting: boolean;
    nodes: Array<{ id: number; path?: string; x: number; y: number }>;
  };
  starmap(): {
    mode: 'starmap' | 'classic' | '3d';
    palette: 'wayfinder' | 'token';
    labels: boolean;
    flow: boolean;
    motion: boolean;
    density: number;
    layout: 'rank' | 'physics';
    fallback: boolean;
    nodes: number;
    edges: number;
    starsDrawn: number;
    labelsDrawn: number;
    flowEdges: number;
    frameMs: number;
    samples: number;
  };
  setStarmap(flags: Partial<{
    palette: 'wayfinder' | 'token'; labels: boolean; flow: boolean; motion: boolean;
    density: number; layout: 'rank' | 'physics';
  }>): void;
  setGraphFixture(count: number): void;
  repos(): Array<{ id: string; label: string; cwd: string; root: string }>;
  repo(): string;
  setRepo(id: string): Promise<void>;
  refreshTree(): Promise<void>;
  voice(): ReturnType<typeof voiceStatus>;
  voiceStart(): void;
  voiceStop(): void;
  voiceSpeak(text: string): Promise<'piper' | 'browser' | 'none'>;
  voiceMute(muted: boolean): void;
  setGlassesProfile(mode: 'auto' | 'off' | 'on'): void;
  /** Test hook: exercise the desktop notification policy in the real browser. */
  notifyTest(category: string, title: string, body: string): boolean;
}

declare global {
  interface Window {
    __RLS__: RlsApi;
    __RLS_READY__: boolean;
  }
}

initTheme();
const host = document.getElementById('app');
if (!host) throw new Error('missing #app host');

const config = currentConfig();
// `daemon.baseUrl` may be page-relative (`./daemon`) so the deployed cockpit
// reaches its daemon through the same-origin nginx seam.
const daemonConfig = resolveDaemonConfig(config.daemon) || config.daemon;
document.documentElement.dataset.compactHeader = String(config.preferences.compactHeader);
const daemon = createDaemonClient(daemonConfig);
setDaemonRuntime(daemon.status(), daemonConfig.baseUrl);
// Hosted multi-user mode renders a login/challenge form into #app and waits
// for a reload. The local no-auth mode falls straight through.
if (!(await ensureAuthenticated(daemon, daemonConfig))) {
  await new Promise<never>(() => {});
}
// Hosted users keep Files/Graph/Studio/VM/Host-terminal; admin-only surfaces
// (Desktop Collabora, Gitea, Local AI) are hidden until their per-user paths land.
document.documentElement.dataset.role = window.__RLS_AUTH_USER__?.role === 'user' ? 'user' : 'admin';

// The facade keeps the shell's subscription stable while the daemon probe
// swaps the simulated provider for the live WebSocket feed.
const telemetry = new TelemetryFacade(new SimulatedTelemetryProvider());
const shell: Shell = createShell(host, telemetry);

window.__RLS__ = {
  workspace: () => shell.workspace(),
  setWorkspace: name => shell.setWorkspace(name),
  setThemeOverride: tokens => shell.setThemeOverride(tokens),
  resetOverrides: () => shell.resetOverrides(),
  daemon: () => daemon.status(),
  opencode: () => getOpenCodeProvider().status(),
  prompt: text => runOpenCodePrompt(text),
  office: () => getOfficeClient().status(),
  officeWrite: (action, name, text, options) => getOfficeClient().write(action, name, text, options),
  collaboration: () => getCollaborationClient().status(),
  desktop: () => getDesktopClient().status(),
  pty: () => getPtyProvider().status(),
  studio: () => studioStatus(),
  studioEdit,
  telemetry: () => telemetry.status(),
  telemetrySamples: () => telemetry.sample(),
  telemetryDrop: () => telemetry.drop(),
  terminalText,
  terminalSend,
  terminalLiveCount,
  camera: () => ({ ...state.cam }),
  graph: () => ({
    mode: state.graphMode,
    selectedNode: state.selectedNode,
    draggingNode: !!state.dragNode,
    orbiting: !!state.dragOrbit,
    nodes: state.nodes.map(node => {
      const point = project(node);
      return { id: node.id, path: node.path, x: point.x, y: point.y };
    }),
  }),
  starmap: () => ({
    mode: state.graphMode === '3d' ? '3d' : state.starmapFallback ? 'classic' : 'starmap',
    palette: state.starmapPalette,
    labels: state.starmapLabels,
    flow: state.starmapFlow,
    motion: state.starmapMotion,
    density: state.starmapDensity,
    ...starmapDiagnostics(),
  }),
  setStarmap: flags => {
    if (flags.palette) state.starmapPalette = flags.palette;
    if (typeof flags.labels === 'boolean') state.starmapLabels = flags.labels;
    if (typeof flags.flow === 'boolean') state.starmapFlow = flags.flow;
    if (typeof flags.motion === 'boolean') state.starmapMotion = flags.motion;
    if (typeof flags.density === 'number') state.starmapDensity = flags.density;
    if (flags.layout) state.starmapLayout = flags.layout;
  },
  setGraphFixture: count => applyStarmapFixture(count),
  repos: () => getRepoRegistry(),
  repo: () => state.repo,
  setRepo: id => switchRepository(id),
  refreshTree: () => refreshActiveTree(),
  voice: () => voiceStatus(),
  voiceStart: () => voiceInput().start(),
  voiceStop: () => voiceInput().stop(),
  voiceSpeak: text => voiceOutput().speak(text),
  voiceMute: muted => voiceOutput().mute(muted),
  setGlassesProfile: mode => applyGlassesProfile(mode),
  notifyTest: (category, title, body) => notify(category as NotificationCategory, title, body),
};
window.addEventListener('beforeunload', closeVoice);
const authUser = window.__RLS_AUTH_USER__;
if (authUser?.role === 'admin') {
  mountAdminPanel(daemonConfig.baseUrl ?? '', authUser);
}
void daemon.probe()
  .then(async () => {
    configureVoice(daemon.status().capabilities, daemonConfig.voice, config.preferences);
    await initRepoProvider(daemonConfig, daemon);
    setGraphProvider(createGraphProvider(daemonConfig, daemon));
    setOpenCodeProvider(createOpenCodeProvider(daemonConfig, daemon));
    setOfficeClient(createOfficeClient(daemonConfig, daemon));
    setCollaborationClient(createCollaborationClient(daemonConfig, daemon));
    setDesktopClient(createDesktopClient(daemonConfig, daemon));
    setVisualSeatClient(createVisualSeatClient(daemonConfig, daemon));
    setPtyProvider(createPtyProvider(daemonConfig, daemon));
    setStudioFileProvider(createStudioFileProvider(daemonConfig, daemon));
    telemetry.swap(createTelemetryProvider(daemonConfig, daemon));
    setDaemonRuntime(daemon.status(), daemonConfig.baseUrl);
    // Views mount before this probe resolves; tell the live surfaces to re-read
    // the providers they were built with so a reload never leaves them offline.
    events.emit('daemon:ready', daemon.status());
    document.dispatchEvent(new CustomEvent('office:status'));
    await refreshGraphFor(state.repo);
  })
  .catch(() => {
    // A failed probe must not leave a settings-only Piper URL active.
    configureVoice([], daemonConfig.voice);
  })
  .finally(() => { window.__RLS_READY__ = true; });
