package main

import (
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
)

const watchDebounce = 200 * time.Millisecond

// fileEvent is the JSON payload emitted on /ws/files.
type fileEvent struct {
	Type string `json:"type"` // repo:changed | tree:updated
	Repo string `json:"repo"`
	Path string `json:"path,omitempty"`
}

// repoWatcher fans fsnotify changes out to WebSocket subscribers, debounced
// per repo so a burst of writes produces one refresh.
type repoWatcher struct {
	mu        sync.Mutex
	subs      map[chan fileEvent]struct{}
	fsw       *fsnotify.Watcher
	roots     map[string]string          // configured absolute root -> repo id
	watched   map[string]map[string]bool // watched dir -> repos that claimed it
	pending   map[string]*time.Timer
	closeOnce sync.Once
}

func isDirectory(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func newRepoWatcher(repos []RepoConfig) (*repoWatcher, error) {
	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	w := &repoWatcher{
		subs:    make(map[chan fileEvent]struct{}),
		fsw:     fsw,
		roots:   make(map[string]string),
		watched: make(map[string]map[string]bool),
		pending: make(map[string]*time.Timer),
	}
	for _, repo := range repos {
		root, err := expandRoot(repo.Root)
		if err != nil || !isDirectory(root) {
			continue
		}
		w.mu.Lock()
		w.roots[root] = repo.ID
		w.mu.Unlock()
		w.watchTree(root, repo.ID)
	}
	go w.loop()
	return w, nil
}

// watchTree registers an existing directory and all non-ignored subdirectories.
// A configured root is also recorded in roots; a recreated subdirectory is not.
func (w *repoWatcher) watchTree(dir, repoID string) {
	if !isDirectory(dir) {
		return
	}
	_ = w.addWatchedDir(dir, repoID)
	_ = filepath.WalkDir(dir, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil || !entry.IsDir() || path == dir {
			return nil
		}
		name := entry.Name()
		if strings.HasPrefix(name, ".") || ignoredDirs[name] {
			return filepath.SkipDir
		}
		_ = w.addWatchedDir(path, repoID)
		return nil
	})
}

func (w *repoWatcher) addWatchedDir(dir, repoID string) error {
	w.mu.Lock()
	if w.watched[dir][repoID] {
		w.mu.Unlock()
		return nil
	}
	w.mu.Unlock()
	if err := w.fsw.Add(dir); err != nil {
		return err
	}
	w.mu.Lock()
	if w.watched[dir] == nil {
		w.watched[dir] = make(map[string]bool)
	}
	w.watched[dir][repoID] = true
	w.mu.Unlock()
	return nil
}

// forgetWatched drops fsnotify bookkeeping for a removed or renamed directory.
// Configured roots stay in roots so a recreated subtree can be re-registered.
func (w *repoWatcher) forgetWatched(path string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for dir := range w.watched {
		if dir == path || strings.HasPrefix(dir, path+string(os.PathSeparator)) {
			delete(w.watched, dir)
		}
	}
}

// subscribe returns a buffered event channel and an unsubscribe function.
// The channel is never closed by the watcher; dropping it is safe.
func (w *repoWatcher) subscribe() (<-chan fileEvent, func()) {
	events := make(chan fileEvent, 16)
	w.mu.Lock()
	w.subs[events] = struct{}{}
	w.mu.Unlock()
	return events, func() {
		w.mu.Lock()
		delete(w.subs, events)
		w.mu.Unlock()
	}
}

func (w *repoWatcher) broadcast(event fileEvent) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for events := range w.subs {
		select {
		case events <- event:
		default:
		}
	}
}

// repoForPath attributes a change to the deepest configured root. Nested
// roots therefore win over their parents regardless of config order.
func (w *repoWatcher) repoForPath(path string) (string, bool) {
	dir := path
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		dir = filepath.Dir(path)
	}
	w.mu.Lock()
	roots := make([]string, 0, len(w.roots))
	for root := range w.roots {
		roots = append(roots, root)
	}
	w.mu.Unlock()
	sort.Slice(roots, func(i, j int) bool {
		if len(roots[i]) != len(roots[j]) {
			return len(roots[i]) > len(roots[j])
		}
		return roots[i] < roots[j]
	})
	for _, root := range roots {
		if dir == root || strings.HasPrefix(dir, root+string(os.PathSeparator)) {
			w.mu.Lock()
			repoID := w.roots[root]
			w.mu.Unlock()
			return repoID, true
		}
	}
	return "", false
}

// relativePath reports the repo-relative slash path of a changed file, so a
// file-bound pane can tell whether its own file changed without re-reading the
// whole tree. It falls back to the basename when the root is no longer known.
func (w *repoWatcher) relativePath(repoID, path string) string {
	w.mu.Lock()
	var root string
	for candidate, id := range w.roots {
		if id == repoID && len(candidate) > len(root) &&
			(candidate == path || strings.HasPrefix(path, candidate+string(os.PathSeparator))) {
			root = candidate
		}
	}
	w.mu.Unlock()
	if root == "" {
		return filepath.Base(path)
	}
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return filepath.Base(path)
	}
	return filepath.ToSlash(rel)
}

func (w *repoWatcher) schedule(repoID, path string) {
	rel := w.relativePath(repoID, path)
	w.mu.Lock()
	if timer, ok := w.pending[repoID]; ok {
		timer.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(watchDebounce, func() {
		w.broadcast(fileEvent{Type: "repo:changed", Repo: repoID, Path: rel})
		w.broadcast(fileEvent{Type: "tree:updated", Repo: repoID, Path: filepath.Base(path)})
		w.mu.Lock()
		// Only remove our own timer; a newer event may have replaced it.
		if w.pending[repoID] == timer {
			delete(w.pending, repoID)
		}
		w.mu.Unlock()
	})
	w.pending[repoID] = timer
	w.mu.Unlock()
}

func (w *repoWatcher) loop() {
	for {
		select {
		case event, ok := <-w.fsw.Events:
			if !ok {
				return
			}
			if event.Op&(fsnotify.Create|fsnotify.Write|fsnotify.Remove|fsnotify.Rename) == 0 {
				continue
			}
			if event.Op&(fsnotify.Remove|fsnotify.Rename) != 0 {
				w.forgetWatched(event.Name)
			}
			repoID, known := w.repoForPath(event.Name)
			if known {
				if event.Op&fsnotify.Create != 0 && isDirectory(event.Name) {
					w.watchTree(event.Name, repoID)
				}
				w.schedule(repoID, event.Name)
			}
		case err, ok := <-w.fsw.Errors:
			if !ok {
				return
			}
			log.Printf("file watch: %v", err)
		}
	}
}

func (w *repoWatcher) close() {
	w.closeOnce.Do(func() {
		w.mu.Lock()
		for _, timer := range w.pending {
			timer.Stop()
		}
		w.mu.Unlock()
		_ = w.fsw.Close()
	})
}
