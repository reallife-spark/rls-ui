package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func studioRequest(method, repo, rel string, body string) *http.Request {
	var reader *strings.Reader
	if body == "" {
		reader = strings.NewReader("")
	} else {
		reader = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, "/api/files/"+repo+"/"+rel, reader)
	req.SetPathValue("repo", repo)
	req.SetPathValue("path", rel)
	return req
}

func TestStudioReadHandlerServesRealText(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "docs"), 0o755); err != nil {
		t.Fatal(err)
	}
	content := "# Fixture index\n\nReal content from disk.\n"
	if err := os.WriteFile(filepath.Join(root, "docs", "index.md"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	withLoopbackCORS(http.HandlerFunc(studioReadHandler([]RepoConfig{{ID: "home", Root: root}}))).
		ServeHTTP(rec, studioRequest(http.MethodGet, "home", "docs/index.md", ""))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	var file studioFile
	if err := json.Unmarshal(rec.Body.Bytes(), &file); err != nil {
		t.Fatal(err)
	}
	if file.Repo != "home" || file.Path != "docs/index.md" || file.Content != content {
		t.Errorf("file = %+v", file)
	}
	if file.Version != studioVersion([]byte(content)) || file.Size != len(content) {
		t.Errorf("version/size = %s/%d", file.Version, file.Size)
	}
}

func TestStudioWriteHandlerAppliesThenRejectsStaleVersion(t *testing.T) {
	root := t.TempDir()
	rel := "docs/index.md"
	if err := os.MkdirAll(filepath.Join(root, "docs"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(rel)), []byte("# first\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	repos := []RepoConfig{{ID: "home", Root: root}}
	handler := withLoopbackCORS(http.HandlerFunc(studioWriteHandler(repos)))

	first := httptest.NewRecorder()
	handler.ServeHTTP(first, studioRequest(http.MethodPost, "home", rel,
		`{"content":"# second\n","baseVersion":"`+studioVersion([]byte("# first\n"))+`"}`))
	if first.Code != http.StatusOK {
		t.Fatalf("first status = %d (%s)", first.Code, first.Body.String())
	}
	var applied studioWriteResult
	if err := json.Unmarshal(first.Body.Bytes(), &applied); err != nil {
		t.Fatal(err)
	}
	if !applied.OK || applied.File.Content != "# second\n" {
		t.Fatalf("applied = %+v", applied)
	}
	if !strings.Contains(first.Body.String(), `"conflict":false`) {
		t.Errorf("success response omits the conflict flag: %s", first.Body.String())
	}
	data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil || string(data) != "# second\n" {
		t.Fatalf("disk = %q, err = %v", data, err)
	}

	stale := httptest.NewRecorder()
	handler.ServeHTTP(stale, studioRequest(http.MethodPost, "home", rel,
		`{"content":"# clobber\n","baseVersion":"`+studioVersion([]byte("# first\n"))+`"}`))
	if stale.Code != http.StatusConflict {
		t.Fatalf("stale status = %d (%s)", stale.Code, stale.Body.String())
	}
	var conflict studioWriteResult
	if err := json.Unmarshal(stale.Body.Bytes(), &conflict); err != nil {
		t.Fatal(err)
	}
	if !conflict.Conflict || conflict.Current == nil || conflict.Current.Content != "# second\n" {
		t.Errorf("conflict = %+v", conflict)
	}
	if data, _ := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel))); string(data) != "# second\n" {
		t.Errorf("stale write clobbered disk: %q", data)
	}
}

func TestStudioWriteCreatesMissingFileFromEmptyBaseline(t *testing.T) {
	root := t.TempDir()
	rec := httptest.NewRecorder()
	withLoopbackCORS(http.HandlerFunc(studioWriteHandler([]RepoConfig{{ID: "home", Root: root}}))).
		ServeHTTP(rec, studioRequest(http.MethodPost, "home", "notes.md", `{"content":"# new\n","baseVersion":""}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	if data, err := os.ReadFile(filepath.Join(root, "notes.md")); err != nil || string(data) != "# new\n" {
		t.Fatalf("disk = %q, err = %v", data, err)
	}
}

func TestStudioResolveFileRefusesTraversalBinaryAndSymlinkEscape(t *testing.T) {
	root := t.TempDir()
	repos := []RepoConfig{{ID: "home", Root: root}}
	for _, rel := range []string{"../secret.md", "/etc/passwd", `docs\secret.md`, "logo.png", "", "notes\x00.md"} {
		if _, err := studioResolveFile(repos, "home", rel); err == nil {
			t.Errorf("accepted unsafe path %q", rel)
		}
	}

	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.md"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "escape")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if _, err := studioResolveFile(repos, "home", "escape/secret.md"); err == nil {
		t.Error("accepted a symlink that escapes the repo root")
	}
}

func TestStudioWriteRejectsOversizePayload(t *testing.T) {
	root := t.TempDir()
	payload := `{"content":"` + strings.Repeat("x", studioMaxFileBytes+1) + `","baseVersion":""}`
	rec := httptest.NewRecorder()
	withLoopbackCORS(http.HandlerFunc(studioWriteHandler([]RepoConfig{{ID: "home", Root: root}}))).
		ServeHTTP(rec, studioRequest(http.MethodPost, "home", "big.md", payload))
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("status = %d, want 413", rec.Code)
	}
}
