import baseTheme from '../config/theme.json';
import baseOffice from '../config/office.json';
import baseDaemon from '../config/daemon.json';
import baseMonitor from '../config/monitor.json';
import baseGraph from '../config/graph.json';
import baseCollaboration from '../config/collaboration.json';
import baseDesktop from '../config/desktop.json';
import basePreferences from '../config/preferences.json';
import baseConnections from '../config/connections.json';
import baseLocalAi from '../config/local-ai.json';
import baseWorkspaces from '../config/workspaces.json';
import { mergeConfig } from './config.ts';
import { normalizePreferences } from './data/preferences.ts';
import { normalizeConnections } from './data/connections.ts';
import { normalizeLocalAi } from './data/local-ai.ts';
import type {
  CollaborationConfig, ConnectionsConfig, DaemonConfig, DesktopConfig, GraphConfig, GraphStyle, LocalAiConfig,
  MonitorConfig, OfficeConfig, PreferencesConfig, RlsConfig, SplitNode, StarmapStyle, ViewName, ViewNode,
  WorkspaceNode,
} from './types.ts';

const STORAGE_KEY = 'rls-ui:config';
// v2 swapped the surface ids: vm is now the noVNC sandbox (was Collabora) and
// collabora is the editor (was vm). Stored overrides from before the swap must
// be remapped exactly once.
const CONFIG_SCHEMA = 2;
const LEGACY_VIEW_IDS: Record<string, ViewName> = { vm: 'collabora', 'vm-display': 'vm' };

export const BASE_CONFIG: RlsConfig = {
  active: baseWorkspaces.active,
  workspaces: baseWorkspaces.workspaces as unknown as Record<string, WorkspaceNode>,
  theme: baseTheme,
  snippets: {},
  office: baseOffice,
  daemon: baseDaemon as unknown as DaemonConfig,
  monitor: baseMonitor as unknown as MonitorConfig,
  graph: baseGraph as unknown as GraphConfig,
  collaboration: baseCollaboration as CollaborationConfig,
  desktop: baseDesktop as DesktopConfig,
  preferences: basePreferences as PreferencesConfig,
  connections: baseConnections as ConnectionsConfig,
  localAi: baseLocalAi as LocalAiConfig,
};

/** Overrides always come back schema-current, so a setter never re-persists
 *  legacy view ids under the new schema marker. */
export function loadOverrides(): Partial<RlsConfig> {
  let raw: Partial<RlsConfig>;
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Partial<RlsConfig>;
  } catch {
    raw = {};
  }
  return schemaVersion(raw) >= CONFIG_SCHEMA ? raw : migrateOverrides(raw);
}

/** Remap the pre-parity view ids in a stored workspace tree. */
function migrateViewNode(node: ViewNode): ViewNode {
  if (node.type === 'leaf') {
    const mapped = LEGACY_VIEW_IDS[node.view as string];
    return mapped ? { ...node, view: mapped } : node;
  }
  if (node.type === 'tabs') return { ...node, children: node.children.map(migrateViewNode) };
  return { ...node, children: node.children.map(migrateViewNode) };
}

function migrateOverrides(overrides: Partial<RlsConfig>): Partial<RlsConfig> {
  if (!overrides.workspaces) return overrides;
  const workspaces: Record<string, WorkspaceNode> = {};
  for (const [name, workspace] of Object.entries(overrides.workspaces)) {
    workspaces[name] = workspace
      ? { ...workspace, main: migrateViewNode(workspace.main) as SplitNode }
      : workspace;
  }
  return { ...overrides, workspaces };
}

function schemaVersion(overrides: Partial<RlsConfig>): number {
  const value = (overrides as Record<string, unknown>).uiSchema;
  return typeof value === 'number' ? value : 1;
}

export function currentConfig(): RlsConfig {
  const merged = mergeConfig(BASE_CONFIG, loadOverrides());
  return {
    ...merged,
    preferences: normalizePreferences(merged.preferences),
    connections: normalizeConnections(merged.connections),
    localAi: normalizeLocalAi(merged.localAi),
  };
}

function writeOverrides(overrides: Partial<RlsConfig>): void {
  (overrides as Record<string, unknown>).uiSchema = CONFIG_SCHEMA;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
}

export function setActiveWorkspace(name: string): void {
  const overrides = loadOverrides();
  overrides.active = name;
  writeOverrides(overrides);
}

export function setThemeOverride(tokens: Record<string, string>): void {
  const overrides = loadOverrides();
  overrides.theme = { ...(overrides.theme || {}), ...tokens };
  writeOverrides(overrides);
}

export function setWorkspaceOverride(name: string, workspace: WorkspaceNode): void {
  const overrides = loadOverrides();
  overrides.workspaces = { ...(overrides.workspaces || {}), [name]: workspace };
  writeOverrides(overrides);
}

export function setSnippet(name: string, css: string): void {
  const overrides = loadOverrides();
  overrides.snippets = { ...(overrides.snippets || {}), [name]: css };
  writeOverrides(overrides);
}

export function setOfficeOverride(patch: Partial<OfficeConfig>): void {
  const overrides = loadOverrides();
  overrides.office = { ...BASE_CONFIG.office, ...(overrides.office || {}), ...patch };
  writeOverrides(overrides);
}

export function setDaemonOverride(patch: Partial<DaemonConfig>): void {
  const overrides = loadOverrides();
  overrides.daemon = { ...BASE_CONFIG.daemon, ...(overrides.daemon || {}), ...patch };
  writeOverrides(overrides);
}

export function setMonitorOverride(monitor: MonitorConfig): void {
  const overrides = loadOverrides();
  overrides.monitor = monitor;
  writeOverrides(overrides);
}

/** Merge the two graph layers without dropping classic or starmap overrides. */
function graphConfig(overrides: Partial<RlsConfig>): GraphConfig {
  return {
    defaults: { ...BASE_CONFIG.graph.defaults, ...(overrides.graph?.defaults || {}) },
    repos: { ...BASE_CONFIG.graph.repos, ...(overrides.graph?.repos || {}) },
    starmap: {
      defaults: { ...BASE_CONFIG.graph.starmap.defaults, ...(overrides.graph?.starmap?.defaults || {}) },
      repos: { ...BASE_CONFIG.graph.starmap.repos, ...(overrides.graph?.starmap?.repos || {}) },
    },
  };
}

/** Write a graph styler value to the global default or a per-repo override. */
export function setGraphStyleOverride(patch: Partial<GraphStyle>, repo: string | null = null): void {
  const overrides = loadOverrides();
  const graph = graphConfig(overrides);
  if (repo) {
    graph.repos[repo] = { ...(graph.repos[repo] || {}), ...patch };
  } else {
    graph.defaults = { ...graph.defaults, ...patch };
  }
  overrides.graph = graph;
  writeOverrides(overrides);
}

/** Write a star-map value to the global default or a per-repo override. */
export function setStarmapStyleOverride(patch: Partial<StarmapStyle>, repo: string | null = null): void {
  const overrides = loadOverrides();
  const graph = graphConfig(overrides);
  if (repo) {
    graph.starmap.repos[repo] = { ...(graph.starmap.repos[repo] || {}), ...patch };
  } else {
    graph.starmap.defaults = { ...graph.starmap.defaults, ...patch };
  }
  overrides.graph = graph;
  writeOverrides(overrides);
}

/** Clear both the classic and star-map override layer for a repo. */
export function clearGraphRepoOverride(repo: string): void {
  const overrides = loadOverrides();
  const graph = graphConfig(overrides);
  if (!graph.repos[repo] && !graph.starmap.repos[repo]) return;
  delete graph.repos[repo];
  delete graph.starmap.repos[repo];
  overrides.graph = graph;
  writeOverrides(overrides);
}

export function setCollaborationOverride(patch: Partial<CollaborationConfig>): void {
  const overrides = loadOverrides();
  overrides.collaboration = { ...BASE_CONFIG.collaboration, ...(overrides.collaboration || {}), ...patch };
  writeOverrides(overrides);
}

export function setDesktopOverride(patch: Partial<DesktopConfig>): void {
  const overrides = loadOverrides();
  overrides.desktop = { ...BASE_CONFIG.desktop, ...(overrides.desktop || {}), ...patch };
  writeOverrides(overrides);
}

export function setPreferencesOverride(patch: Partial<PreferencesConfig>): void {
  const overrides = loadOverrides();
  overrides.preferences = normalizePreferences({
    ...BASE_CONFIG.preferences,
    ...(overrides.preferences || {}),
    ...patch,
  });
  writeOverrides(overrides);
}

export function setConnectionsOverride(patch: Partial<ConnectionsConfig>): void {
  const overrides = loadOverrides();
  overrides.connections = normalizeConnections({
    ...BASE_CONFIG.connections,
    ...(overrides.connections || {}),
    ...patch,
  });
  writeOverrides(overrides);
}

export function setLocalAiOverride(patch: Partial<LocalAiConfig>): void {
  const overrides = loadOverrides();
  overrides.localAi = normalizeLocalAi({
    ...BASE_CONFIG.localAi,
    ...(overrides.localAi || {}),
    ...patch,
  });
  writeOverrides(overrides);
}

export function resetOverrides(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export function configBundle(): string {
  return JSON.stringify(currentConfig(), null, 2);
}

export async function saveToRepo(): Promise<{ ok: boolean; error?: string }> {
  const config = currentConfig();
  const files: Record<string, string> = {
    'config/workspaces.json': JSON.stringify({ active: config.active, workspaces: config.workspaces }, null, 2) + '\n',
    'config/theme.json': JSON.stringify(config.theme, null, 2) + '\n',
    'config/office.json': JSON.stringify(config.office, null, 2) + '\n',
    'config/daemon.json': JSON.stringify(config.daemon, null, 2) + '\n',
    'config/monitor.json': JSON.stringify(config.monitor, null, 2) + '\n',
    'config/graph.json': JSON.stringify(config.graph, null, 2) + '\n',
    'config/collaboration.json': JSON.stringify(config.collaboration, null, 2) + '\n',
    'config/desktop.json': JSON.stringify(config.desktop, null, 2) + '\n',
    'config/preferences.json': JSON.stringify(config.preferences, null, 2) + '\n',
    'config/connections.json': JSON.stringify(config.connections, null, 2) + '\n',
    'config/local-ai.json': JSON.stringify(config.localAi, null, 2) + '\n',
  };
  Object.entries(config.snippets).forEach(([name, css]) => {
    files[`config/snippets/${name.replace(/[^a-z0-9_-]/gi, '_')}.css`] = css;
  });
  const response = await fetch('./__rls/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ files }),
  });
  if (!response.ok) return { ok: false, error: `dev server only (HTTP ${response.status})` };
  if (!(response.headers.get('content-type') || '').includes('application/json')) {
    return { ok: false, error: 'dev server only' };
  }
  return response.json() as Promise<{ ok: boolean; error?: string }>;
}

export function allViewNames(config: RlsConfig): string[] {
  const names = new Set<string>();
  const walk = (node: ViewNode) => {
    if (node.type === 'leaf') names.add(node.view);
    else node.children.forEach(walk);
  };
  Object.values(config.workspaces).forEach(workspace => walk(workspace.main));
  return [...names];
}
