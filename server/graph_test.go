package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func writeGraphFixture(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	files := map[string]string{
		"README.md":        "See [[Docs/Index]] and [utils](./src/utils.ts).\n",
		"Docs/Index.md":    "Back to [[README]] and [[missing]].\n",
		"src/utils.ts":     "export const x = 1;\n",
		"src/index.ts":     "import { x } from './utils.ts';\n",
		"src/types.ts":     "export type Y = number;\n",
		"src/lazy.ts":      "export const lazy = 1;\n",
		"src/multi.ts":     "import {\n  x,\n} from './utils';\nimport type { Y } from './types';\nconst lazy = import('./lazy');\n// import './commented';\n/*\nimport './blocked';\n*/\n",
		"src/commented.ts": "export const commented = 1;\n",
		"src/blocked.ts":   "export const blocked = 1;\n",
		"server/util.go":   "package server\nfunc Util() {}\n",
		"main.go":          "package main\nimport (\n\t\"fmt\"\n\t\"github.com/reallife-spark/rls-ui/server/util\"\n)\nvar _ = fmt.Sprint\n",
		"mod.py":           "from src.utils import x\nimport os\n",
		"old.h":            "#include \"src/utils.h\"\n",
		"src/utils.h":      "const int x = 1;\n",
	}
	for name, content := range files {
		path := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func TestBuildGraphExtractsMarkdownAndCodeEdges(t *testing.T) {
	graph, err := buildGraph(writeGraphFixture(t), graphMaxNodes)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{
		"README.md\x00Docs/Index.md":   true,
		"README.md\x00src/utils.ts":    true,
		"Docs/Index.md\x00README.md":   true,
		"src/index.ts\x00src/utils.ts": true,
		"src/multi.ts\x00src/utils.ts": true,
		"src/multi.ts\x00src/types.ts": true,
		"src/multi.ts\x00src/lazy.ts":  true,
		"main.go\x00server/util.go":    true,
		"mod.py\x00src/utils.ts":       true,
		"old.h\x00src/utils.h":         true,
	}
	if len(graph.Links) != len(want) {
		t.Fatalf("links = %+v, want exactly %d edges", graph.Links, len(want))
	}
	for _, link := range graph.Links {
		key := link.Source + "\x00" + link.Target
		if !want[key] {
			t.Errorf("unexpected link %s -> %s", link.Source, link.Target)
		}
	}
	paths := map[string]bool{}
	for _, node := range graph.Nodes {
		if paths[node.Path] {
			t.Errorf("duplicate path node %q", node.Path)
		}
		paths[node.Path] = true
		if node.Label != filepath.Base(node.Path) {
			t.Errorf("node label %q for path %q", node.Label, node.Path)
		}
	}
	if !paths["Docs/Index.md"] || !paths["src/utils.ts"] {
		t.Fatalf("nodes missing expected paths: %+v", graph.Nodes)
	}
}

func TestBuildGraphKeepsDuplicateBasenamesDistinct(t *testing.T) {
	root := t.TempDir()
	for _, dir := range []string{"a", "b"} {
		path := filepath.Join(root, dir, "AGENTS.md")
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("see [[b/AGENTS]]\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	graph, err := buildGraph(root, graphMaxNodes)
	if err != nil {
		t.Fatal(err)
	}
	paths := map[string]bool{}
	for _, node := range graph.Nodes {
		paths[node.Path] = true
	}
	if !paths["a/AGENTS.md"] || !paths["b/AGENTS.md"] {
		t.Fatalf("duplicate basenames collapsed: %+v", graph.Nodes)
	}
	if len(graph.Links) != 1 || graph.Links[0].Source != "a/AGENTS.md" || graph.Links[0].Target != "b/AGENTS.md" {
		t.Fatalf("links = %+v, want a/AGENTS.md -> b/AGENTS.md", graph.Links)
	}
}

func TestResolveGraphTargetPrefersExplicitPathAndDropsAmbiguous(t *testing.T) {
	files := map[string]bool{}
	paths := []string{
		"README.md", "docs/README.md", "docs/AGENTS.md", "src/AGENTS.md",
		"src/index.ts", "src/utils.ts", "test/utils.ts", "server/util.go", "tools/util.py",
	}
	for _, path := range paths {
		files[path] = true
	}
	cases := []struct {
		from, raw, want string
	}{
		{"docs/README.md", "docs/AGENTS", "docs/AGENTS.md"},
		{"docs/README.md", "../README", "README.md"},
		{"README.md", "./src/utils.ts", "src/utils.ts"},
		{"src/index.md", "utils.ts", "src/utils.ts"},
		{"README.md", "src/index.ts", "src/index.ts"},
		{"main.go", "github.com/reallife-spark/rls-ui/server/util", "server/util.go"},
		{"docs/README.md", "util", ""},
	}
	for _, tc := range cases {
		if got := resolveGraphTarget(files, paths, tc.from, tc.raw); got != tc.want {
			t.Errorf("resolveGraphTarget(%q, %q) = %q, want %q", tc.from, tc.raw, got, tc.want)
		}
	}
}

func TestBuildGraphResolvesWikilinkWithDuplicateBasename(t *testing.T) {
	root := t.TempDir()
	files := map[string]string{
		"docs/README.md": "see [[docs/AGENTS]]\n",
		"docs/AGENTS.md": "docs agent\n",
		"src/AGENTS.md":  "src agent\n",
		"README.md":      "root\n",
	}
	for name, content := range files {
		path := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	graph, err := buildGraph(root, graphMaxNodes)
	if err != nil {
		t.Fatal(err)
	}
	if len(graph.Links) != 1 || graph.Links[0].Source != "docs/README.md" ||
		graph.Links[0].Target != "docs/AGENTS.md" {
		t.Fatalf("links = %+v, want docs/README.md -> docs/AGENTS.md", graph.Links)
	}
}

func TestGraphHandlerRejectsUnknownRepo(t *testing.T) {
	handler := graphHandler([]RepoConfig{{ID: "demo", Root: t.TempDir()}})
	req := httptest.NewRequest(http.MethodGet, "/api/repos/nope/graph", nil)
	rec := httptest.NewRecorder()
	handler(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
}
