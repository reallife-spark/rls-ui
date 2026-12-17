import { REPOSITORIES, type FileNode } from './repositories.ts';
import {
  createMockRepoProvider, findNodeByPath, withPaths, type DirEntry, type DirListing, type RepoInfo, type RepoProvider,
} from './live-repos.ts';

let provider: RepoProvider = createMockRepoProvider();
let tree: FileNode[] = withPaths(REPOSITORIES.home.tree);
let registry: RepoInfo[] = [];
const expandedByRepo = new Map<string, Set<string>>();

export const getRepoProvider = (): RepoProvider => provider;
export const setRepoProvider = (value: RepoProvider): void => { provider = value; };

export const getActiveTree = (): FileNode[] => tree;
export const setActiveTree = (value: FileNode[]): void => { tree = value; };

export const getRepoRegistry = (): RepoInfo[] => registry;
export const setRepoRegistry = (value: RepoInfo[]): void => { registry = value; };

export const findActiveNode = (path: string): FileNode | null => findNodeByPath(tree, path);

/** Expansion survives live tree refetches, keyed by repo and relative path. */
export function getExpandedPaths(repo: string): Set<string> {
  return expandedByRepo.get(repo) || new Set<string>();
}

export function setExpandedPath(repo: string, path: string, expanded: boolean): void {
  let paths = expandedByRepo.get(repo);
  if (!paths) { paths = new Set<string>(); expandedByRepo.set(repo, paths); }
  if (expanded) paths.add(path);
  else paths.delete(path);
}

export function clearExpandedPaths(repo: string): void {
  expandedByRepo.delete(repo);
}

// Lazy per-directory listing (ADR 0027): the pane loads one level per request
// and keeps it until an fsnotify event says the directory changed.
interface CachedDir {
  entries: DirEntry[];
  truncated: boolean;
}

const dirCache = new Map<string, CachedDir>();
const dirErrors = new Set<string>();

const dirKey = (repo: string, path: string): string => `${repo}\u0000${path}`;

export function getDirListing(repo: string, path: string): CachedDir | null {
  return dirCache.get(dirKey(repo, path)) || null;
}

export function hasDirError(repo: string, path: string): boolean {
  return dirErrors.has(dirKey(repo, path));
}

export function setDirListing(repo: string, path: string, listing: DirListing): void {
  dirCache.set(dirKey(repo, path), { entries: listing.entries, truncated: listing.truncated });
  dirErrors.delete(dirKey(repo, path));
}

export function setDirError(repo: string, path: string): void {
  dirErrors.add(dirKey(repo, path));
}

/** Drop every cached level for one repo (full resync or repo switch). */
export function clearDirCache(repo: string): void {
  const prefix = `${repo}\u0000`;
  for (const key of dirCache.keys()) if (key.startsWith(prefix)) dirCache.delete(key);
  for (const key of dirErrors) if (key.startsWith(prefix)) dirErrors.delete(key);
}

/** Directories already loaded for a repo, so a refresh can refetch just those. */
export function cachedDirPaths(repo: string): string[] {
  const prefix = `${repo}\u0000`;
  const paths: string[] = [];
  for (const key of dirCache.keys()) if (key.startsWith(prefix)) paths.push(key.slice(prefix.length));
  return paths;
}

/** Build the visible tree from cached levels plus the expanded-path set. */
export function buildVisibleTree(repo: string): FileNode[] {
  const expanded = getExpandedPaths(repo);
  const build = (entries: DirEntry[], parent: string): FileNode[] => entries.map(entry => {
    const path = parent ? `${parent}/${entry.name}` : entry.name;
    if (entry.type === 'file') {
      return { name: entry.name, type: 'file' as const, path, ...(entry.link ? { link: entry.link } : {}) };
    }
    const listing = dirCache.get(dirKey(repo, path));
    const open = expanded.has(path);
    return {
      name: entry.name,
      type: 'folder' as const,
      path,
      expanded: open,
      ...(entry.link ? { link: entry.link } : {}),
      ...(listing
        ? { truncated: listing.truncated, children: build(listing.entries, path) }
        : open ? { loading: true } : {}),
      ...(open && !listing && dirErrors.has(dirKey(repo, path)) ? { loading: false, error: true } : {}),
    };
  });
  return build(dirCache.get(dirKey(repo, ''))?.entries || [], '');
}
