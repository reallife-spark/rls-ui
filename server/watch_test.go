package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRepoWatcherBroadcastsTreeUpdatedOnFileCreate(t *testing.T) {
	root := t.TempDir()
	watcher, err := newRepoWatcher([]RepoConfig{{ID: "demo", Root: root}})
	if err != nil {
		t.Fatalf("newRepoWatcher: %v", err)
	}
	defer watcher.close()

	events, unsubscribe := watcher.subscribe()
	defer unsubscribe()

	if err := os.WriteFile(filepath.Join(root, "new.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	deadline := time.After(2 * time.Second)
	for {
		select {
		case event := <-events:
			if event.Type == "tree:updated" {
				if event.Repo != "demo" {
					t.Errorf("event repo = %q, want demo", event.Repo)
				}
				return
			}
		case <-deadline:
			t.Fatal("no tree:updated event within 2s")
		}
	}
}

func TestRepoWatcherRepoChangedCarriesRelativePath(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "docs"), 0o755); err != nil {
		t.Fatal(err)
	}
	watcher, err := newRepoWatcher([]RepoConfig{{ID: "demo", Root: root}})
	if err != nil {
		t.Fatal(err)
	}
	defer watcher.close()
	events, unsubscribe := watcher.subscribe()
	defer unsubscribe()

	if err := os.WriteFile(filepath.Join(root, "docs", "index.md"), []byte("# live\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	deadline := time.After(2 * time.Second)
	for {
		select {
		case event := <-events:
			if event.Type == "repo:changed" {
				if event.Path != "docs/index.md" {
					t.Errorf("path = %q, want docs/index.md", event.Path)
				}
				return
			}
		case <-deadline:
			t.Fatal("no repo:changed event within 2s")
		}
	}
}

func TestRepoWatcherWatchesDirectoriesCreatedAfterStart(t *testing.T) {
	root := t.TempDir()
	watcher, err := newRepoWatcher([]RepoConfig{{ID: "demo", Root: root}})
	if err != nil {
		t.Fatal(err)
	}
	defer watcher.close()
	events, unsubscribe := watcher.subscribe()
	defer unsubscribe()

	nested := filepath.Join(root, "fresh")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	waitForTreeEvent(t, events, 2*time.Second)
	// Let the debounce timer fire before writing inside the new directory.
	time.Sleep(watchDebounce + 100*time.Millisecond)
	if err := os.WriteFile(filepath.Join(nested, "inside.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	waitForTreeEvent(t, events, 2*time.Second)
}

func waitForTreeEvent(t *testing.T, events <-chan fileEvent, timeout time.Duration) {
	t.Helper()
	waitForRepoEvent(t, events, "", timeout)
}

func waitForRepoEvent(t *testing.T, events <-chan fileEvent, repo string, timeout time.Duration) {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case event := <-events:
			if event.Type == "tree:updated" && (repo == "" || event.Repo == repo) {
				return
			}
		case <-deadline:
			t.Fatalf("no tree:updated event for repo %q within %s", repo, timeout)
		}
	}
}

func TestRepoWatcherWatchesRecreatedDirectories(t *testing.T) {
	root := t.TempDir()
	watcher, err := newRepoWatcher([]RepoConfig{{ID: "demo", Root: root}})
	if err != nil {
		t.Fatal(err)
	}
	defer watcher.close()
	events, unsubscribe := watcher.subscribe()
	defer unsubscribe()

	sub := filepath.Join(root, "recreated")
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	waitForTreeEvent(t, events, 2*time.Second)
	time.Sleep(watchDebounce + 100*time.Millisecond)
	if err := os.RemoveAll(sub); err != nil {
		t.Fatal(err)
	}
	waitForTreeEvent(t, events, 2*time.Second)
	time.Sleep(watchDebounce + 100*time.Millisecond)
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	waitForTreeEvent(t, events, 2*time.Second)
	time.Sleep(watchDebounce + 100*time.Millisecond)
	if err := os.WriteFile(filepath.Join(sub, "inside.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	waitForTreeEvent(t, events, 2*time.Second)
}

func TestRepoWatcherAttributesNestedRootToDeepestRepo(t *testing.T) {
	outer := t.TempDir()
	nested := filepath.Join(outer, "nested")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	watcher, err := newRepoWatcher([]RepoConfig{
		{ID: "outer", Root: outer},
		{ID: "nested", Root: nested},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer watcher.close()
	events, unsubscribe := watcher.subscribe()
	defer unsubscribe()

	if err := os.WriteFile(filepath.Join(nested, "x.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	waitForRepoEvent(t, events, "nested", 2*time.Second)
}

func TestRepoWatcherIgnoresUnknownDirectories(t *testing.T) {
	root := t.TempDir()
	watcher, err := newRepoWatcher([]RepoConfig{{ID: "demo", Root: root}})
	if err != nil {
		t.Fatalf("newRepoWatcher: %v", err)
	}
	defer watcher.close()

	events, unsubscribe := watcher.subscribe()
	defer unsubscribe()

	other := t.TempDir()
	if err := os.WriteFile(filepath.Join(other, "unrelated.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	select {
	case event := <-events:
		t.Errorf("unexpected event from an unwatched directory: %+v", event)
	case <-time.After(400 * time.Millisecond):
	}
}
