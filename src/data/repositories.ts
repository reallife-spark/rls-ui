export interface FileNode {
  name: string;
  type: 'file' | 'folder';
  expanded?: boolean;
  path?: string;           // repo-relative identity; filled by withPaths()
  link?: string;           // symlink target reported by the daemon
  loading?: boolean;       // expanded folder whose level is still being fetched
  error?: boolean;         // expanded folder whose level failed to load
  truncated?: boolean;     // daemon capped this directory listing
  children?: FileNode[];
}

export interface Repository {
  label: string;
  cwd: string;
  tree: FileNode[];
}

export const REPOSITORIES: Record<string, Repository> = {
  home: {
    label: '~/home (All Repos)',
    cwd: '~/home',
    tree: [
      { name: '00_System', type: 'folder', expanded: true, children: [
        { name: 'AGENTS.md', type: 'file' },
        { name: 'CONTEXT.md', type: 'file' },
        { name: 'vault-map.md', type: 'file' },
        { name: 'repo-map', type: 'folder', expanded: false, children: [
          { name: 'index.md', type: 'file' },
          { name: 'external-work.md', type: 'file' },
        ] },
      ] },
      { name: '02_Daily', type: 'folder', expanded: false, children: [
        { name: '2026-11-22.md', type: 'file' },
        { name: 'PLAN.md', type: 'file' },
      ] },
      { name: '05_Knowledge', type: 'folder', expanded: false, children: [
        { name: 'MEMORY.md', type: 'file' },
        { name: 'skills', type: 'folder', expanded: false, children: [
          { name: 'using-superpowers.md', type: 'file' },
          { name: 'writing-plans.md', type: 'file' },
        ] },
      ] },
      { name: '06_Projects', type: 'folder', expanded: true, children: [
        { name: 'rls-ui', type: 'folder', expanded: true, children: [
          { name: 'index.html', type: 'file' },
          { name: 'AGENTS.md', type: 'file' },
          { name: 'README.md', type: 'file' },
        ] },
      ] },
    ],
  },
  sparknet: {
    label: 'sparknet',
    cwd: '~/sparknet',
    tree: [
      { name: 'AGENTS.md', type: 'file' },
      { name: 'gospark', type: 'folder', expanded: true, children: [
        { name: 'main.go', type: 'file' },
        { name: 'telemetry.go', type: 'file' },
        { name: 'config.yaml', type: 'file' },
      ] },
      { name: 'peer-node', type: 'folder', expanded: false, children: [
        { name: 'AGENTS.md', type: 'file' },
        { name: 'peer.py', type: 'file' },
      ] },
      { name: 'master-node', type: 'folder', expanded: false, children: [
        { name: 'registry.go', type: 'file' },
        { name: 'signing.go', type: 'file' },
      ] },
    ],
  },
  'obsidian-vault': {
    label: 'obsidian-vault',
    cwd: '~/obsidian-vault',
    tree: [
      { name: 'index.md', type: 'file' },
      { name: 'concepts', type: 'folder', expanded: true, children: [
        { name: 'knowledge-graph.md', type: 'file' },
        { name: 'backlinks.md', type: 'file' },
        { name: 'atomic-notes.md', type: 'file' },
      ] },
      { name: 'daily', type: 'folder', expanded: false, children: [
        { name: '2026-11-22.md', type: 'file' },
        { name: '2026-11-21.md', type: 'file' },
      ] },
    ],
  },
  office: {
    label: 'office (Collabora shared)',
    cwd: 'agx64:/srv/docs',
    tree: [],
  },
  'opencode-core': {
    label: 'opencode-core',
    cwd: '~/opencode-core',
    tree: [
      { name: 'AGENTS.md', type: 'file' },
      { name: 'src', type: 'folder', expanded: true, children: [
        { name: 'index.ts', type: 'file' },
        { name: 'session.ts', type: 'file' },
        { name: 'server.ts', type: 'file' },
        { name: 'graph.ts', type: 'file' },
      ] },
      { name: 'tests', type: 'folder', expanded: false, children: [
        { name: 'graph.test.ts', type: 'file' },
      ] },
      { name: 'package.json', type: 'file' },
    ],
  },
};

/** Flatten file nodes while preserving their repo-relative identity. */
export function collectFileNodes(tree: FileNode[]): FileNode[] {
  const files: FileNode[] = [];
  const walk = (items: FileNode[]) => items.forEach(item => {
    if (item.type === 'file') files.push(item);
    else if (item.children) walk(item.children);
  });
  walk(tree);
  return files;
}

export function collectFiles(tree: FileNode[]): string[] {
  return collectFileNodes(tree).map(node => node.name);
}

export function fileExt(name: string): string {
  const parts = name.split('.');
  return parts.length > 1 ? (parts.pop() as string).toLowerCase() : 'other';
}
