package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestReposHandlerServesRegistryAsJson(t *testing.T) {
	rec := httptest.NewRecorder()
	withLoopbackCORS(http.HandlerFunc(reposHandler([]RepoConfig{{ID: "home", Label: "Home", Root: "/mnt/knowledge/home"}}))).
		ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/repos", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var body []RepoInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	if len(body) != 1 || body[0].ID != "home" || body[0].Root != "/mnt/knowledge/home" {
		t.Errorf("body = %+v", body)
	}
}

func TestRepoTreeHandlerServesPathKeyedNodes(t *testing.T) {
	root := t.TempDir()
	if err := writeTestFile(root, "README.md"); err != nil {
		t.Fatal(err)
	}
	repos := []RepoConfig{{ID: "home", Root: root}}
	req := httptest.NewRequest(http.MethodGet, "/api/repos/home/tree", nil)
	req.SetPathValue("id", "home")
	rec := httptest.NewRecorder()
	withLoopbackCORS(http.HandlerFunc(repoTreeHandler(repos))).ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	var body []FileNode
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	if len(body) != 1 || body[0].Name != "README.md" || body[0].Path != "README.md" || body[0].Type != "file" {
		t.Errorf("body = %+v", body)
	}
}

func TestRepoTreeHandlerRejectsUnknownRepo(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/repos/missing/tree", nil)
	req.SetPathValue("id", "missing")
	withLoopbackCORS(http.HandlerFunc(repoTreeHandler(nil))).ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404", rec.Code)
	}
	var body struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Error == "" {
		t.Errorf("body = %s, err = %v", rec.Body.String(), err)
	}
}

func TestRepoDirHandlerServesOneLevel(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeTestFile(root, "README.md"); err != nil {
		t.Fatal(err)
	}
	if err := writeTestFile(root, "src/a.ts"); err != nil {
		t.Fatal(err)
	}
	repos := []RepoConfig{{ID: "home", Root: root}}
	req := httptest.NewRequest(http.MethodGet, "/api/repos/home/dir?path=src", nil)
	req.SetPathValue("id", "home")
	rec := httptest.NewRecorder()
	withLoopbackCORS(http.HandlerFunc(repoDirHandler(repos))).ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	var body dirListing
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	if body.Path != "src" || body.Truncated || len(body.Entries) != 1 ||
		body.Entries[0].Path != "src/a.ts" || body.Entries[0].Type != "file" {
		t.Errorf("body = %+v", body)
	}
}

func TestRepoDirHandlerExposesLinkTargets(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "real"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("real", filepath.Join(root, "linked")); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	repos := []RepoConfig{{ID: "home", Root: root}}
	req := httptest.NewRequest(http.MethodGet, "/api/repos/home/dir", nil)
	req.SetPathValue("id", "home")
	rec := httptest.NewRecorder()
	withLoopbackCORS(http.HandlerFunc(repoDirHandler(repos))).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	var body dirListing
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	var linked *FileNode
	for i := range body.Entries {
		if body.Entries[i].Name == "linked" {
			linked = &body.Entries[i]
		}
	}
	if linked == nil || linked.Link != "real" || linked.Type != "folder" {
		t.Fatalf("linked entry = %+v", linked)
	}
}

func TestRepoDirHandlerRejectsUnknownRepoAndUnsafePath(t *testing.T) {
	repos := []RepoConfig{{ID: "home", Root: t.TempDir()}}
	for _, tc := range []struct {
		name   string
		repoID string
		path   string
		want   int
	}{
		{"unknown repo", "missing", "", http.StatusNotFound},
		{"traversal", "home", "../etc", http.StatusBadRequest},
		{"missing dir", "home", "does-not-exist", http.StatusNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/repos/"+tc.repoID+"/dir?path="+tc.path, nil)
			req.SetPathValue("id", tc.repoID)
			rec := httptest.NewRecorder()
			withLoopbackCORS(http.HandlerFunc(repoDirHandler(repos))).ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Errorf("status = %d, want %d (%s)", rec.Code, tc.want, rec.Body.String())
			}
		})
	}
}

func writeTestFile(root, name string) error {
	return os.WriteFile(filepath.Join(root, name), []byte("x"), 0o644)
}

// The phone tree must show every file type, not a curated subset: images,
// binaries, dotfiles, extensionless files and folders all have to survive the
// listing. Only repository metadata and dependency trees are skipped.
func TestRepoDirHandlerListsEveryFileType(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{
		"README.md", "photo.png", "archive.zip", "blob.bin", "Makefile", ".env",
		".hidden.conf", "ünïcode.txt", "README",
	} {
		if err := writeTestFile(root, name); err != nil {
			t.Fatal(err)
		}
	}
	for _, dir := range []string{"src", ".git", "node_modules", "assets"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	repos := []RepoConfig{{ID: "home", Root: root}}
	req := httptest.NewRequest(http.MethodGet, "/api/repos/home/dir", nil)
	req.SetPathValue("id", "home")
	rec := httptest.NewRecorder()
	withLoopbackCORS(http.HandlerFunc(repoDirHandler(repos))).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	var body dirListing
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	got := map[string]string{}
	for _, entry := range body.Entries {
		got[entry.Name] = entry.Type
	}
	for _, want := range []string{
		"README.md", "photo.png", "archive.zip", "blob.bin", "Makefile", ".env",
		".hidden.conf", "ünïcode.txt", "README", "src", "assets",
	} {
		if _, ok := got[want]; !ok {
			t.Errorf("missing %q in %v", want, got)
		}
	}
	for _, skipped := range []string{".git", "node_modules"} {
		if _, ok := got[skipped]; ok {
			t.Errorf("%q should stay hidden from the tree", skipped)
		}
	}
	if got["src"] != "folder" || got["photo.png"] != "file" {
		t.Errorf("wrong types: %v", got)
	}
}
