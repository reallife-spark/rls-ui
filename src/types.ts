export type ViewName = 'file-explorer' | 'graph' | 'terminal' | 'studio' | 'collabora' | 'vm' | 'opencode' | 'gitea' | 'local-ai';

export interface LeafNode {
  id: string;
  type: 'leaf';
  view: ViewName;
  shared?: boolean;
  state?: Record<string, unknown>;
  icon?: string;
  title?: string;
}

export interface TabsNode {
  id: string;
  type: 'tabs';
  currentTab?: number;
  children: ViewNode[];
}

export interface SplitNode {
  id: string;
  type: 'split';
  direction: 'horizontal' | 'vertical';
  ratio: number[];
  limits?: Array<[number, number]>;
  minSize?: number[];
  children: ViewNode[];
}

export type ViewNode = LeafNode | TabsNode | SplitNode;

export interface WorkspaceNode {
  id?: string;
  terminalOpen?: boolean;
  main: SplitNode;
}

export interface OfficeConfig {
  editorBaseUrl: string;   // http(s) origin of Collabora, no path
  wopiBaseUrl: string;     // host-reachable origin of the WOPI host
  manifestUrl: string;     // host-reachable manifest URL
  wopiServerBase?: string; // container-reachable WOPI base for WOPISrc; defaults to wopiBaseUrl
  document: string;        // default DOCX name shown in the editor
}

export interface DaemonRepoConfig {
  id: string;
  label: string;
  root: string;            // daemon-side root; never resolved in the browser
}

export interface VoiceConfig {
  enabled: boolean;          // browser voice controls are shown only when true
  piperUrl: string;          // browser-reachable daemon origin for the Piper proxy
  language: string;          // recognition and synthesis language tag
  glasses: 'auto' | 'off' | 'on'; // external-display surface profile
}

export interface DaemonConfig {
  baseUrl: string;         // browser-reachable origin of the optional daemon; empty = mock mode
  publicBaseUrl?: string;  // page-relative seam for a deployed cockpit (e.g. ./daemon)
  enabled: boolean;        // false = never probe the daemon
  activeRepo?: string;     // repo to focus once the live registry arrives
  repos?: DaemonRepoConfig[]; // daemon registry; roots stay config-side
  opencode?: { baseUrl?: string; uiProxyAddr?: string; uiUrl?: string }; // loopback agent server + UI proxy
  voice?: VoiceConfig;     // optional synthesis proxy; absent keeps legacy mock mode
}

export interface MonitorTarget {
  id: string;
  label: string;
  host: string;            // empty = run the monitor on the daemon host
  user: string;            // empty = let the SSH config choose
  port: number;            // 0 or 22 = SSH default
  command: string;         // allow-listed monitor: htop, jtop, top
  custom?: boolean;        // true only for targets added through the + form
}

export interface MonitorConfig {
  targets: MonitorTarget[];
  patterns: Array<{ match: string; command: string }>;
}

export interface GraphStyle {
  nodeColor: string;       // token name (fallback for unclassified nodes)
  nodeSize: number;
  nodeFill: string;        // token name for dimmed nodes
  selectedColor: string;   // token name for selection/hover
  mutedColor: string;      // token name for isolated/dimmed nodes and edges
  edgeColor: string;
  edgeHighlight: string;
  edgeWidth: number;
  labels: boolean;
  labelSize: number;
  labelColor: string;
  background: string;
  border: string;
  mode: '2d' | '3d';
  isolate: boolean;
}

export interface StarmapStyle {
  palette: 'wayfinder' | 'token';
  density: number;
  motion: boolean;
  labels: boolean;
  flow: boolean;
  layout: 'rank' | 'physics';
}

export interface StarmapConfig {
  defaults: StarmapStyle;
  repos: Record<string, Partial<StarmapStyle>>;
}

export interface GraphConfig {
  defaults: GraphStyle;
  repos: Record<string, Partial<GraphStyle>>;
  starmap: StarmapConfig;
}

export interface CollaborationConfig {
  enabled: boolean;
  human: { seatId: string; displayName: string };
  ai: { seatId: string; label: string };
  activity: { path: string; limit: number };
  ui: { activityLimit: number; aiLabel: string; showMePhrase: string };
}

export interface DesktopConfig {
  enabled: boolean;
  runtime: string;
  image?: string;
  seatPool: string[];
  vncPortRange: [number, number];
  sharedRepoRoot?: string;
  snapshotDir: string;
  vmName?: string;
  libvirtHost?: string;
  libvirtUser?: string;
  vncPort?: number;
  goldenSnapshot?: string;
  ui: { placeholder: string; modeLabel: string; noVncAssetPath: string };
}

export type ConnectionType = 'local' | 'tunnel' | 'cloud';

/** Desktop equivalent of the mobile connection directory entry. */
export interface ConnectionEntry {
  id: string;
  name: string;
  url: string;
  type: ConnectionType;
  directory?: string;
  lastConnected?: string;
  active?: boolean;
}

export interface ConnectionsConfig {
  entries: ConnectionEntry[];
  pageSize: number;
}

export type DisplaySwitchMode = 'ask' | 'off' | 'always-when-foreground';
export type LocalePreference = 'system' | 'en' | 'zh-Hans' | 'ru';

export interface NotificationPreferences {
  permissions: boolean;
  questions: boolean;
  completed: boolean;
  errors: boolean;
  connection: boolean;
}

export interface SecurityPreferences {
  requireBiometric: boolean;
  requireBiometricForMessages: boolean;
}

/**
 * Desktop preferences mirrored from the mobile Settings screen. Mobile-native
 * capabilities (biometrics, OS notifications, draw-over-other-apps) keep the
 * same rows and state, but the desktop UI labels them as adaptations rather
 * than pretending the platform primitive exists.
 */
export interface PreferencesConfig {
  locale: LocalePreference;
  compactHeader: boolean;
  notifications: NotificationPreferences;
  security: SecurityPreferences;
  crashReporting: boolean;
  voiceType: string;
  voiceRate: number;
  voicePitch: number;
  conversationMode: boolean;
  conversationSilenceMs: number;
  conversationListenMs: number;
  conversationBubble: boolean;
  displaySwitchMode: DisplaySwitchMode;
}

/** Desktop adapter settings for the mobile Local AI tab. */
export type RagMode = 'off' | 'prefetch' | 'agentic' | 'hybrid';
export type CagMode = 'off' | 'spine' | 'session' | 'docs' | 'profile';
export type FusionMode = 'fused' | 'evidence' | 'dual';
export type RetrievalScope = 'context' | 'repos' | 'home';
export type RetrievalSource = 'repo' | 'home' | 'device';

// RetrievalConfig mirrors the daemon's context options. RAG and CAG are
// independent: each may be off on its own, and both on gives one melded answer.
// `fusion` selects how strongly the two layers are kept apart.
export interface RetrievalConfig {
  rag: RagMode;
  cag: CagMode;
  fusion: FusionMode;
  scope: RetrievalScope;
  sources: RetrievalSource[];
  budget: number;
  limit: number;
}

export interface LocalAiConfig {
  runtimeBaseUrl: string;
  modelId: string;
  workplaceContext: boolean;
  fullDeviceAccess: boolean;
  useGpu: boolean;
  contextBudget: number;
  retrieval: RetrievalConfig;
}

export interface RlsConfig {
  active: string;
  workspaces: Record<string, WorkspaceNode>;
  theme: Record<string, string>;
  snippets: Record<string, string>;
  office: OfficeConfig;
  daemon: DaemonConfig;
  monitor: MonitorConfig;
  graph: GraphConfig;
  collaboration: CollaborationConfig;
  desktop: DesktopConfig;
  preferences: PreferencesConfig;
  connections: ConnectionsConfig;
  localAi: LocalAiConfig;
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export interface ViewContext {
  workspace: string;
  config: RlsConfig;
  setWorkspace(name: string): void;
  setThemeOverride(tokens: Record<string, string>): void;
  resetOverrides(): void;
  emit(event: string, payload?: unknown): void;
  on(event: string, handler: (payload?: unknown) => void): void;
}
