package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// RepoConfig is the daemon-side shape of one entry in config/daemon.json.
type RepoConfig struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Root  string `json:"root"`
}

// RepoInfo is the browser-facing registry entry.
type RepoInfo struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Cwd   string `json:"cwd"`
	Root  string `json:"root"`
}

// FileNode mirrors the frontend's FileNode and adds a repo-relative path used
// as the stable identity for focus and graph edges.
type FileNode struct {
	Name     string     `json:"name"`
	Type     string     `json:"type"`
	Path     string     `json:"path"`
	Link     string     `json:"link,omitempty"` // symlink target as stored; dir listing only
	Children []FileNode `json:"children,omitempty"`
}

var ignoredDirs = map[string]bool{
	"node_modules": true, ".git": true, "dist": true, ".obsidian": true,
	".superpowers": true, "vendor": true, ".cache": true, ".venv": true,
	"__pycache__": true,
}

// dirExcludedNames is the only name filter for the lazy directory listing used
// by the phone Files pane. Dotfiles and build/vendor folders stay visible; only
// repository metadata and dependency trees are skipped.
var dirExcludedNames = map[string]bool{
	".git": true, "node_modules": true,
}

var (
	errRepoPathInvalid      = errors.New("invalid repo path")
	errRepoPathNotDirectory = errors.New("repo path is not a directory")
	errRepoPathOutsideRoot  = errors.New("repo path escapes root")
)

func expandRoot(root string) (string, error) {
	if root == "" {
		return "", fmt.Errorf("empty repo root")
	}
	if root == "~" || strings.HasPrefix(root, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("resolve home for %q: %w", root, err)
		}
		root = filepath.Join(home, strings.TrimPrefix(strings.TrimPrefix(root, "~"), "/"))
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return "", fmt.Errorf("resolve repo root %q: %w", root, err)
	}
	return filepath.Clean(abs), nil
}

func defaultRepos() []RepoConfig {
	return []RepoConfig{{ID: "home", Label: "~/home (All Repos)", Root: "~/home"}}
}

func loadRepos(path string) ([]RepoConfig, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return defaultRepos(), nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var cfg struct {
		Repos []RepoConfig `json:"repos"`
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	if len(cfg.Repos) == 0 {
		return defaultRepos(), nil
	}
	for i := range cfg.Repos {
		if cfg.Repos[i].ID == "" {
			cfg.Repos[i].ID = fmt.Sprintf("repo-%d", i)
		}
		if cfg.Repos[i].Label == "" {
			cfg.Repos[i].Label = cfg.Repos[i].ID
		}
		root, err := expandRoot(cfg.Repos[i].Root)
		if err != nil {
			return nil, err
		}
		cfg.Repos[i].Root = root
	}
	return cfg.Repos, nil
}

func listRepos(repos []RepoConfig) []RepoInfo {
	out := make([]RepoInfo, 0, len(repos))
	for _, repo := range repos {
		root, err := expandRoot(repo.Root)
		if err != nil {
			continue
		}
		out = append(out, RepoInfo{ID: repo.ID, Label: repo.Label, Cwd: root, Root: root})
	}
	return out
}

func findRepo(repos []RepoConfig, id string) (RepoConfig, bool) {
	for _, repo := range repos {
		if repo.ID == id {
			return repo, true
		}
	}
	return RepoConfig{}, false
}

// buildTree indexes root up to maxDepth levels and maxNodes total entries.
// Paths are forward-slash and repo-relative so they are stable across hosts.
func buildTree(root string, maxDepth, maxNodes int) ([]FileNode, error) {
	abs, err := expandRoot(root)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return nil, fmt.Errorf("stat repo root %q: %w", abs, err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("repo root is not a directory: %q", abs)
	}
	count := 0
	return readTreeDir(abs, "", 1, maxDepth, maxNodes, &count)
}

func readTreeDir(root, rel string, depth, maxDepth, maxNodes int, count *int) ([]FileNode, error) {
	if depth > maxDepth || *count >= maxNodes {
		return nil, nil
	}
	entries, err := os.ReadDir(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil {
		return nil, fmt.Errorf("read dir %q: %w", rel, err)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })

	nodes := make([]FileNode, 0, len(entries))
	for _, entry := range entries {
		if *count >= maxNodes {
			break
		}
		name := entry.Name()
		if strings.HasPrefix(name, ".") || (entry.IsDir() && ignoredDirs[name]) {
			continue
		}
		path := name
		if rel != "" {
			path = rel + "/" + name
		}
		node := FileNode{Name: name, Type: "file", Path: path}
		if entry.IsDir() {
			node.Type = "folder"
			if depth < maxDepth {
				children, err := readTreeDir(root, path, depth+1, maxDepth, maxNodes, count)
				if err == nil {
					node.Children = children
				}
			}
		}
		*count++
		nodes = append(nodes, node)
	}
	return nodes, nil
}

// isRepoRelativePath reports whether rel is a safe repo-relative slash path.
// Empty is the repo root. Absolute paths, backslashes, NUL and "."/".." or
// empty segments are rejected so a request can never escape the configured root.
func isRepoRelativePath(rel string) bool {
	if rel == "" {
		return true
	}
	if strings.HasPrefix(rel, "/") || strings.ContainsAny(rel, "\\\x00") {
		return false
	}
	for _, segment := range strings.Split(rel, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return false
		}
	}
	return true
}

// readDirListing returns one level of a repo directory for the phone Files
// pane. Dotfiles and build/vendor folders are included; only .git and
// node_modules are skipped. Entries are sorted by name and capped at
// maxEntries (0 means no cap). The bool reports whether the cap truncated it.
func readDirListing(root, rel string, maxEntries int) ([]FileNode, bool, error) {
	if !isRepoRelativePath(rel) {
		return nil, false, errRepoPathInvalid
	}
	abs, err := expandRoot(root)
	if err != nil {
		return nil, false, err
	}
	dir := abs
	if rel != "" {
		dir = filepath.Join(abs, filepath.FromSlash(rel))
	}
	resolvedRoot, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return nil, false, fmt.Errorf("resolve repo root %q: %w", abs, err)
	}
	resolvedDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return nil, false, fmt.Errorf("resolve dir %q: %w", rel, err)
	}
	if resolvedDir != resolvedRoot &&
		!strings.HasPrefix(resolvedDir, resolvedRoot+string(os.PathSeparator)) {
		return nil, false, errRepoPathOutsideRoot
	}
	info, err := os.Stat(resolvedDir)
	if err != nil {
		return nil, false, fmt.Errorf("stat dir %q: %w", rel, err)
	}
	if !info.IsDir() {
		return nil, false, errRepoPathNotDirectory
	}
	entries, err := os.ReadDir(resolvedDir)
	if err != nil {
		return nil, false, fmt.Errorf("read dir %q: %w", rel, err)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })

	nodes := make([]FileNode, 0, len(entries))
	truncated := false
	for _, entry := range entries {
		if dirExcludedNames[entry.Name()] {
			continue
		}
		if maxEntries > 0 && len(nodes) >= maxEntries {
			truncated = true
			break
		}
		path := entry.Name()
		if rel != "" {
			path = rel + "/" + entry.Name()
		}
		node := FileNode{Name: entry.Name(), Type: "file", Path: path}
		if entry.IsDir() {
			node.Type = "folder"
		}
		if entry.Type()&os.ModeSymlink != 0 {
			// Report the link target as stored so the phone can show where a
			// row points. A symlinked directory (skills farms, shared folders)
			// must still open as a folder, but only when it resolves inside the
			// repo root; an escaping or broken link degrades to a file row.
			if target, linkErr := os.Readlink(filepath.Join(resolvedDir, entry.Name())); linkErr == nil {
				node.Link = target
			}
			if target, statErr := filepath.EvalSymlinks(filepath.Join(resolvedDir, entry.Name())); statErr == nil {
				if info, statErr := os.Stat(target); statErr == nil && info.IsDir() &&
					(target == resolvedRoot || strings.HasPrefix(target, resolvedRoot+string(os.PathSeparator))) {
					node.Type = "folder"
				}
			}
		}
		nodes = append(nodes, node)
	}
	return nodes, truncated, nil
}
