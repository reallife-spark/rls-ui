package main

import (
	"fmt"
	"net/http"
	"os"
	pathpkg "path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const graphMaxNodes = 300

// GraphNode and GraphLink use repo-relative path ids; the browser maps them
// to numeric render indices.
type GraphNode struct {
	Path  string `json:"path"`
	Label string `json:"label"`
	Group string `json:"group"`
}

type GraphLink struct {
	Source string `json:"source"`
	Target string `json:"target"`
}

type GraphData struct {
	Nodes []GraphNode `json:"nodes"`
	Links []GraphLink `json:"links"`
}

var (
	wikilinkRe     = regexp.MustCompile(`\[\[([^\[\]]+)\]\]`)
	markdownRe     = regexp.MustCompile(`\[[^\]]*\]\(([^)]+)\)`)
	jsImportRe     = regexp.MustCompile(`(?ms)^\s*(?:import|export)\s+(?:type\s+)?(?:(?:\{[^{}]*\}|[\w$*]+(?:\s+as\s+[\w$]+)?|[\w$*]+\s*,\s*\{[^{}]*\})\s+from\s+)?["']([^"']+)["']`)
	jsRequireRe    = regexp.MustCompile(`\brequire\(\s*["']([^"']+)["']\s*\)`)
	jsDynamicImpRe = regexp.MustCompile(`\bimport\(\s*["']([^"')]+)["']\s*\)`)
	goImportRe     = regexp.MustCompile(`(?m)^\s*import\s+(?:[A-Za-z_]\w*\s+)?["']([^"']+)["']`)
	goBlockRe      = regexp.MustCompile(`(?s)import\s*\(([^)]*)\)`)
	quotedRe       = regexp.MustCompile(`["']([^"']+)["']`)
	pyFromRe       = regexp.MustCompile(`(?m)^\s*from\s+([\w.]+)\s+import\s+`)
	pyImportRe     = regexp.MustCompile(`(?m)^\s*import\s+([\w.,\s]+)$`)
	includeRe      = regexp.MustCompile(`(?m)^\s*#\s*include\s*[<"]([^>"]+)[>"]`)
)

func graphHandler(repos []RepoConfig) http.HandlerFunc {
	return graphHandlerFor(staticRepos(repos))
}

func graphHandlerFor(resolve repoResolver) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		repo, ok := findRepo(resolve(r), r.PathValue("id"))
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown repo: " + r.PathValue("id")})
			return
		}
		graph, err := buildGraph(repo.Root, graphMaxNodes)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, graph)
	}
}

func buildGraph(root string, maxNodes int) (GraphData, error) {
	abs, err := expandRoot(root)
	if err != nil {
		return GraphData{}, err
	}
	if !isDirectory(abs) {
		return GraphData{}, fmt.Errorf("repo root is not a directory: %q", abs)
	}
	contents := make(map[string][]byte)
	err = filepath.WalkDir(abs, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		if entry.IsDir() {
			if path == abs {
				return nil
			}
			name := entry.Name()
			if strings.HasPrefix(name, ".") || ignoredDirs[name] {
				return filepath.SkipDir
			}
			return nil
		}
		if len(contents) >= maxNodes {
			return nil
		}
		info, err := entry.Info()
		if err != nil || info.Size() > 1<<20 {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		rel, err := filepath.Rel(abs, path)
		if err != nil {
			return nil
		}
		contents[filepath.ToSlash(rel)] = data
		return nil
	})
	if err != nil {
		return GraphData{}, err
	}

	paths := make([]string, 0, len(contents))
	for path := range contents {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	files := make(map[string]bool, len(paths))
	nodes := make([]GraphNode, 0, len(paths))
	for _, path := range paths {
		files[path] = true
		label := filepath.Base(path)
		nodes = append(nodes, GraphNode{Path: path, Label: label, Group: extensionGroup(label)})
	}

	links := make([]GraphLink, 0)
	seen := make(map[string]bool)
	for _, path := range paths {
		for _, raw := range extractTargets(path, string(contents[path])) {
			target := resolveGraphTarget(files, paths, path, raw)
			if target == "" || target == path {
				continue
			}
			key := path + "\x00" + target
			if seen[key] {
				continue
			}
			seen[key] = true
			links = append(links, GraphLink{Source: path, Target: target})
		}
	}
	return GraphData{Nodes: nodes, Links: links}, nil
}

func extensionGroup(name string) string {
	ext := filepath.Ext(name)
	if ext == "" {
		return "other"
	}
	return strings.TrimPrefix(strings.ToLower(ext), ".")
}

func hasExtension(name string) bool { return pathpkg.Ext(name) != "" }

// stripJSComments removes comments before import extraction so commented-out
// imports do not become graph edges. Newlines are preserved for line anchors.
func stripJSComments(content string) string {
	var out strings.Builder
	inLine, inBlock := false, false
	quote := byte(0)
	for i := 0; i < len(content); i++ {
		c := content[i]
		next := byte(0)
		if i+1 < len(content) {
			next = content[i+1]
		}
		if inLine {
			if c == '\n' {
				inLine = false
				out.WriteByte(c)
			}
			continue
		}
		if inBlock {
			if c == '*' && next == '/' {
				inBlock = false
				i++
			} else if c == '\n' {
				out.WriteByte(c)
			}
			continue
		}
		if quote != 0 {
			out.WriteByte(c)
			if c == '\\' && next != 0 {
				i++
				out.WriteByte(next)
				continue
			}
			if c == quote {
				quote = 0
			}
			continue
		}
		if c == '/' && next == '/' {
			inLine = true
			i++
			continue
		}
		if c == '/' && next == '*' {
			inBlock = true
			i++
			continue
		}
		if c == '\'' || c == '"' || c == '`' {
			quote = c
		}
		out.WriteByte(c)
	}
	return out.String()
}

// extensionCandidates keeps an extensionless spelling resolvable without
// guessing across duplicate basenames at this stage.
func extensionCandidates(base string) []string {
	base = pathpkg.Clean(base)
	candidates := []string{base}
	if hasExtension(base) {
		return candidates
	}
	for _, ext := range []string{".md", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".go", ".py", ".h", ".hpp"} {
		candidates = append(candidates, base+ext)
	}
	for _, index := range []string{"index.md", "index.ts", "index.tsx", "index.js", "index.go", "index.py"} {
		candidates = append(candidates, pathpkg.Join(base, index))
	}
	return candidates
}

// uniqueSuffixMatch handles host-prefixed module imports (for example
// github.com/acme/repo/pkg/util) by trying progressively shorter path suffixes.
// Ambiguous matches are dropped instead of silently choosing one duplicate.
func uniqueSuffixMatch(paths []string, base string) string {
	base = strings.TrimPrefix(pathpkg.Clean(base), "./")
	if base == "" || base == "." {
		return ""
	}
	parts := strings.Split(base, "/")
	for i := 0; i < len(parts); i++ {
		suffix := strings.Join(parts[i:], "/")
		var matches []string
		for _, candidate := range paths {
			noExt := strings.TrimSuffix(candidate, pathpkg.Ext(candidate))
			if candidate == suffix || noExt == suffix ||
				strings.HasSuffix(candidate, "/"+suffix) || strings.HasSuffix(noExt, "/"+suffix) {
				matches = append(matches, candidate)
			}
		}
		if len(matches) == 1 {
			return matches[0]
		}
		if len(matches) > 1 {
			return ""
		}
	}
	return ""
}

func extractTargets(path, content string) []string {
	var targets []string
	ext := extensionGroup(path)
	add := func(values ...string) {
		for _, value := range values {
			if value != "" {
				targets = append(targets, value)
			}
		}
	}
	switch ext {
	case "md", "markdown":
		for _, match := range wikilinkRe.FindAllStringSubmatch(content, -1) {
			target := match[1]
			if split := strings.IndexAny(target, "|#"); split >= 0 {
				target = target[:split]
			}
			add(strings.TrimSpace(target))
		}
		for _, match := range markdownRe.FindAllStringSubmatch(content, -1) {
			add(match[1])
		}
	case "ts", "tsx", "js", "jsx", "mjs", "cjs":
		clean := stripJSComments(content)
		for _, match := range jsImportRe.FindAllStringSubmatch(clean, -1) {
			add(match[1])
		}
		for _, match := range jsRequireRe.FindAllStringSubmatch(clean, -1) {
			add(match[1])
		}
		for _, match := range jsDynamicImpRe.FindAllStringSubmatch(clean, -1) {
			add(match[1])
		}
	case "go":
		for _, match := range goImportRe.FindAllStringSubmatch(content, -1) {
			add(match[1])
		}
		for _, block := range goBlockRe.FindAllStringSubmatch(content, -1) {
			for _, match := range quotedRe.FindAllStringSubmatch(block[1], -1) {
				add(match[1])
			}
		}
	case "py":
		for _, match := range pyFromRe.FindAllStringSubmatch(content, -1) {
			add(strings.ReplaceAll(match[1], ".", "/"))
		}
		for _, match := range pyImportRe.FindAllStringSubmatch(content, -1) {
			for _, name := range strings.Split(match[1], ",") {
				add(strings.ReplaceAll(strings.TrimSpace(name), ".", "/"))
			}
		}
	case "c", "cc", "cpp", "cxx", "h", "hpp", "hh":
		for _, match := range includeRe.FindAllStringSubmatch(content, -1) {
			add(match[1])
		}
	}
	return targets
}

// resolveGraphTarget resolves markdown and import spellings against the indexed
// file set. The deterministic rule is: root-relative or explicitly relative
// spellings first, then extension/index candidates, then a unique path-suffix
// match for host-prefixed modules. Ambiguous targets are dropped.
func resolveGraphTarget(files map[string]bool, paths []string, from, raw string) string {
	target := strings.TrimSpace(raw)
	target = strings.Trim(target, `"'<>()`)
	if target == "" || strings.HasPrefix(target, "http://") || strings.HasPrefix(target, "https://") ||
		strings.HasPrefix(target, "mailto:") || strings.HasPrefix(target, "data:") || strings.HasPrefix(target, "#") {
		return ""
	}
	if hash := strings.IndexAny(target, "#?"); hash >= 0 {
		target = target[:hash]
	}
	target = strings.TrimSpace(target)
	if target == "" {
		return ""
	}

	base := pathpkg.Clean(strings.TrimPrefix(target, "/"))
	var candidates []string
	switch {
	case strings.HasPrefix(target, "/"):
		candidates = extensionCandidates(base)
	case strings.HasPrefix(target, "./") || strings.HasPrefix(target, "../"):
		candidates = extensionCandidates(pathpkg.Join(pathpkg.Dir(from), base))
	case hasExtension(target):
		// Bare extension-bearing links are written as relative Markdown links
		// in practice, so try the source directory before the repo root.
		candidates = append(extensionCandidates(pathpkg.Join(pathpkg.Dir(from), base)), base)
	default:
		// Wikilinks and bare imports are root-relative first; same-directory
		// files are a fallback for repositories without a root match.
		candidates = append(extensionCandidates(base), extensionCandidates(pathpkg.Join(pathpkg.Dir(from), base))...)
	}
	for _, candidate := range candidates {
		if files[candidate] {
			return candidate
		}
	}
	return uniqueSuffixMatch(paths, base)
}
