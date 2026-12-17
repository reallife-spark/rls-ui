import { collectFileNodes, fileExt, REPOSITORIES, type FileNode } from './repositories.ts';
import { withPaths } from './live-repos.ts';
import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export interface ParsedGraphNode {
  path: string;
  label: string;
  group: string;
}

export interface ParsedGraphLink {
  source: string;
  target: string;
}

export interface ParsedGraph {
  nodes: ParsedGraphNode[];
  links: ParsedGraphLink[];
}

export interface GraphProvider {
  graph(id: string): Promise<ParsedGraph>;
}

export interface GraphProviderOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 800;

function isGraphNode(value: unknown): value is ParsedGraphNode {
  if (!value || typeof value !== 'object') return false;
  const node = value as Record<string, unknown>;
  return typeof node.path === 'string' && typeof node.label === 'string' && typeof node.group === 'string';
}

function isGraphLink(value: unknown): value is ParsedGraphLink {
  if (!value || typeof value !== 'object') return false;
  const link = value as Record<string, unknown>;
  return typeof link.source === 'string' && typeof link.target === 'string';
}

/** Shared offline graph: the synthetic edges the cockpit shipped with. */
export function mockGraphForTree(tree: FileNode[]): ParsedGraph {
  const files = collectFileNodes(tree);
  const nodes: ParsedGraphNode[] = files.map(file => {
    const label = file.name;
    return { path: file.path || label, label, group: fileExt(label) };
  });
  const links: ParsedGraphLink[] = [];
  nodes.forEach((node, i) => {
    if (nodes.length < 2) return;
    let target = (i * 7 + 3) % nodes.length;
    if (target === i) target = (i + 1) % nodes.length;
    links.push({ source: node.path, target: nodes[target].path });
    if (i % 3 === 0) {
      const second = (i + 1) % nodes.length;
      if (second !== i) links.push({ source: node.path, target: nodes[second].path });
    }
  });
  return { nodes, links };
}

/** Offline fallback: the same synthetic edges the cockpit shipped with. */
export function createMockGraphProvider(): GraphProvider {
  return {
    async graph(id) {
      return mockGraphForTree(withPaths(REPOSITORIES[id]?.tree || []));
    },
  };
}

/** Daemon-backed graph parsed from wikilinks and code imports. */
export function createLiveGraphProvider(baseUrl: string, options: GraphProviderOptions = {}): GraphProvider {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const origin = baseUrl.trim().replace(/\/+$/, '');
  return {
    async graph(id) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await doFetch(`${origin}/api/repos/${encodeURIComponent(id)}/graph`, { signal: controller.signal });
        if (!response.ok) throw new Error(`daemon responded ${response.status}`);
        const value: unknown = await response.json();
        if (!value || typeof value !== 'object') throw new Error('unexpected graph payload');
        const payload = value as Record<string, unknown>;
        if (!Array.isArray(payload.nodes) || !payload.nodes.every(isGraphNode) ||
            !Array.isArray(payload.links) || !payload.links.every(isGraphLink)) {
          throw new Error('unexpected graph payload');
        }
        return { nodes: payload.nodes, links: payload.links };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function createGraphProvider(
  config: DaemonConfig | null | undefined,
  daemon: DaemonClient,
  options: GraphProviderOptions = {},
): GraphProvider {
  const status = daemon.status();
  const baseUrl = typeof config?.baseUrl === 'string' ? config.baseUrl.trim().replace(/\/+$/, '') : '';
  if (!status.available || !status.capabilities.includes('graph') || !baseUrl) return createMockGraphProvider();
  return createLiveGraphProvider(baseUrl, options);
}

let provider: GraphProvider = createMockGraphProvider();
export const getGraphProvider = (): GraphProvider => provider;
export const setGraphProvider = (value: GraphProvider): void => { provider = value; };
