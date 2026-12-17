package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func wsTestServer(t *testing.T, watcher *repoWatcher, trustedOrigin string) (string, func()) {
	t.Helper()
	srv := httptest.NewServer(filesWSHandler(watcher, trustedOrigin))
	return "ws://" + strings.TrimPrefix(srv.URL, "http://") + "/ws/files", srv.Close
}

func TestFilesWSRejectsNonLoopbackOrigin(t *testing.T) {
	watcher, err := newRepoWatcher(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer watcher.close()
	url, closeServer := wsTestServer(t, watcher, "https://real-life.dev")
	defer closeServer()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	header := http.Header{}
	header.Set("Origin", "https://example.test")
	_, resp, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: header})
	if err == nil {
		t.Fatal("non-loopback origin was accepted")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("response = %+v, want 403", resp)
	}
}

func TestFilesWSStreamsTreeUpdatedToLoopbackBrowser(t *testing.T) {
	root := t.TempDir()
	watcher, err := newRepoWatcher([]RepoConfig{{ID: "demo", Root: root}})
	if err != nil {
		t.Fatal(err)
	}
	defer watcher.close()
	url, closeServer := wsTestServer(t, watcher, "https://real-life.dev")
	defer closeServer()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	header := http.Header{}
	header.Set("Origin", "http://127.0.0.1:5173")
	conn, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: header})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "bye")

	if err := os.WriteFile(filepath.Join(root, "live.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read event: %v", err)
	}
	var event fileEvent
	if err := json.Unmarshal(data, &event); err != nil {
		t.Fatalf("decode event %q: %v", data, err)
	}
	if event.Type != "repo:changed" && event.Type != "tree:updated" {
		t.Errorf("event type = %q, want repo:changed or tree:updated", event.Type)
	}
	if event.Repo != "demo" {
		t.Errorf("event repo = %q, want demo", event.Repo)
	}
}
