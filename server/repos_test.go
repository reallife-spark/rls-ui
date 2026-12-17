package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadReposReadsConfigFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "daemon.json")
	content := `{"repos":[{"id":"home","label":"Home vault","root":"/mnt/knowledge/home"}]}`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	repos, err := loadRepos(path)
	if err != nil {
		t.Fatalf("loadRepos: %v", err)
	}
	if len(repos) != 1 || repos[0].ID != "home" || repos[0].Label != "Home vault" || repos[0].Root != "/mnt/knowledge/home" {
		t.Errorf("repos = %+v", repos)
	}
}

func TestListReposExposesIdLabelCwdAndRoot(t *testing.T) {
	repos := []RepoConfig{{ID: "home", Label: "Home vault", Root: "/mnt/knowledge/home"}}
	got := listRepos(repos)
	if len(got) != 1 {
		t.Fatalf("listRepos = %+v", got)
	}
	if got[0].ID != "home" || got[0].Label != "Home vault" || got[0].Cwd != "/mnt/knowledge/home" || got[0].Root != "/mnt/knowledge/home" {
		t.Errorf("repo = %+v", got[0])
	}
}

func TestBuildTreeUsesRepoRelativePathsAndSkipsIgnoredDirs(t *testing.T) {
	root := t.TempDir()
	mkdir := func(parts ...string) {
		if err := os.MkdirAll(filepath.Join(append([]string{root}, parts...)...), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write := func(name string) {
		if err := os.WriteFile(filepath.Join(root, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mkdir("00_System", "repo-map")
	write("00_System/AGENTS.md")
	write("00_System/repo-map/index.md")
	mkdir(".git")
	write(".git/config")
	mkdir("node_modules")
	write("node_modules/dep.js")

	nodes, err := buildTree(root, 3, 100)
	if err != nil {
		t.Fatalf("buildTree: %v", err)
	}
	if len(nodes) != 1 || nodes[0].Name != "00_System" || nodes[0].Path != "00_System" || nodes[0].Type != "folder" {
		t.Fatalf("top level = %+v", nodes)
	}
	if len(nodes[0].Children) != 2 {
		t.Fatalf("children = %+v", nodes[0].Children)
	}
	if nodes[0].Children[0].Path != "00_System/AGENTS.md" || nodes[0].Children[0].Type != "file" {
		t.Errorf("file node = %+v", nodes[0].Children[0])
	}
	sub := nodes[0].Children[1]
	if sub.Path != "00_System/repo-map" || len(sub.Children) != 1 || sub.Children[0].Path != "00_System/repo-map/index.md" {
		t.Errorf("nested node = %+v", sub)
	}
	for _, node := range nodes {
		if node.Name == ".git" || node.Name == "node_modules" {
			t.Errorf("ignored directory %q was indexed", node.Name)
		}
	}
}

func TestFindRepoRejectsUnknownId(t *testing.T) {
	repos := []RepoConfig{{ID: "home", Root: "/mnt/knowledge/home"}}
	if _, ok := findRepo(repos, "missing"); ok {
		t.Error("unknown repo id was accepted")
	}
}

func TestReadDirListingShowsDotEntriesButSkipsGitAndNodeModules(t *testing.T) {
	root := t.TempDir()
	mkdir := func(parts ...string) {
		if err := os.MkdirAll(filepath.Join(append([]string{root}, parts...)...), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write := func(parts ...string) {
		if err := os.WriteFile(filepath.Join(append([]string{root}, parts...)...), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mkdir(".opencode", "agents")
	write(".gitignore")
	write(".opencode/agents/a.md")
	write("AGENTS.md")
	mkdir("src")
	write("src/a.ts")
	mkdir("dist")
	write("dist/bundle.js")
	mkdir(".git")
	write(".git/config")
	mkdir("node_modules", "dep")
	write("node_modules/dep/index.js")

	nodes, truncated, err := readDirListing(root, "", 100)
	if err != nil {
		t.Fatalf("readDirListing: %v", err)
	}
	if truncated {
		t.Fatal("root listing was unexpectedly truncated")
	}
	var names []string
	for _, node := range nodes {
		names = append(names, node.Name)
	}
	want := []string{".gitignore", ".opencode", "AGENTS.md", "dist", "src"}
	if len(names) != len(want) {
		t.Fatalf("names = %v, want %v", names, want)
	}
	for i := range want {
		if names[i] != want[i] {
			t.Fatalf("names = %v, want %v", names, want)
		}
	}

	nested, _, err := readDirListing(root, "src", 100)
	if err != nil {
		t.Fatalf("readDirListing src: %v", err)
	}
	if len(nested) != 1 || nested[0].Path != "src/a.ts" || nested[0].Type != "file" {
		t.Fatalf("nested = %+v", nested)
	}
}

func TestReadDirListingCapsAndRejectsUnsafePaths(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"a", "b", "c"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	nodes, truncated, err := readDirListing(root, "", 2)
	if err != nil {
		t.Fatalf("readDirListing: %v", err)
	}
	if !truncated || len(nodes) != 2 {
		t.Fatalf("nodes = %d, truncated = %v", len(nodes), truncated)
	}
	for _, bad := range []string{"../x", "/etc", "a/../b", "a//b", "a\\b", "a\x00b"} {
		if _, _, err := readDirListing(root, bad, 10); err == nil {
			t.Errorf("unsafe path %q was accepted", bad)
		}
	}
}

func TestReadDirListingRejectsSymlinkEscape(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	if _, _, err := readDirListing(root, "link", 10); err == nil {
		t.Fatal("symlink outside the repo root was accepted")
	}
}

func TestReadDirListingTreatsInnerSymlinkDirAsFolder(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "real"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("real", filepath.Join(root, "linked")); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(root, "outside")); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	nodes, _, err := readDirListing(root, "", 10)
	if err != nil {
		t.Fatalf("readDirListing: %v", err)
	}
	byName := map[string]FileNode{}
	for _, node := range nodes {
		byName[node.Name] = node
	}
	if byName["linked"].Type != "folder" {
		t.Errorf("inner symlink type = %q, want folder", byName["linked"].Type)
	}
	if byName["linked"].Link != "real" {
		t.Errorf("inner symlink link = %q, want real", byName["linked"].Link)
	}
	if byName["outside"].Type != "file" {
		t.Errorf("escaping symlink type = %q, want file", byName["outside"].Type)
	}
	if byName["outside"].Link == "" {
		t.Errorf("escaping symlink lost its target")
	}
	if byName["real"].Link != "" {
		t.Errorf("plain directory reported a link target %q", byName["real"].Link)
	}
	children, _, err := readDirListing(root, "linked", 10)
	if err != nil {
		t.Fatalf("readDirListing linked: %v", err)
	}
	if len(children) != 0 {
		t.Errorf("linked dir children = %+v, want none", children)
	}
}
