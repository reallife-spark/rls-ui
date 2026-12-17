package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
)

// F08 binds Studio's source pane to a real repo file. The daemon owns path
// resolution; the browser only ever sends a repo id and a repo-relative path.
const studioMaxFileBytes = 2 << 20

// Only text-like files are editable in Studio. Office documents stay with the
// Collabora/WOPI bridge (F09), and binary files are refused rather than
// rendered as replacement characters.
var studioTextExt = map[string]bool{
	".md": true, ".markdown": true, ".mdown": true, ".txt": true, ".rst": true,
	".html": true, ".htm": true, ".css": true, ".js": true, ".mjs": true,
	".ts": true, ".tsx": true, ".jsx": true, ".json": true, ".yaml": true,
	".yml": true, ".toml": true, ".go": true, ".py": true, ".sh": true,
	".svg": true, ".xml": true, ".sql": true, ".env": true,
}

type studioFile struct {
	Repo    string `json:"repo"`
	Path    string `json:"path"`
	Content string `json:"content"`
	Version string `json:"version"`
	Size    int    `json:"size"`
}

type studioWriteRequest struct {
	Content     string `json:"content"`
	BaseVersion string `json:"baseVersion"`
}

// conflict is deliberately not omitempty: the browser validates the full
// ok/conflict contract on every response, including successful writes.
type studioWriteResult struct {
	OK       bool        `json:"ok"`
	Conflict bool        `json:"conflict"`
	File     studioFile  `json:"file,omitempty"`
	Current  *studioFile `json:"current,omitempty"`
	Error    string      `json:"error,omitempty"`
}

// studioVersion is the optimistic-concurrency token. A writer must present the
// version it read; a mismatch means somebody else changed the file first.
func studioVersion(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func studioTextFile(name string) bool {
	return studioTextExt[strings.ToLower(filepath.Ext(name))]
}

// studioResolvePath resolves symlinks on the full path when it exists, and on
// the parent directory otherwise, so a newly created file inside a symlinked
// parent cannot escape the configured root.
func studioResolvePath(abs string) string {
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		return resolved
	}
	parent := filepath.Dir(abs)
	if resolved, err := filepath.EvalSymlinks(parent); err == nil {
		return filepath.Join(resolved, filepath.Base(abs))
	}
	return filepath.Clean(abs)
}

// studioResolveFile maps a browser-supplied repo id and slash path to an
// absolute file inside that repo. Traversal, absolute paths, backslashes and
// symlinks leaving the repo are all rejected.
func studioResolveFile(repos []RepoConfig, repoID, rel string) (string, error) {
	repo, ok := findRepo(repos, repoID)
	if !ok {
		return "", fmt.Errorf("unknown repo: %s", repoID)
	}
	root, err := expandRoot(repo.Root)
	if err != nil {
		return "", err
	}
	root = resolveExisting(root)

	rel = strings.TrimSpace(rel)
	if rel == "" {
		return "", errors.New("missing file path")
	}
	if strings.HasPrefix(rel, "/") || strings.Contains(rel, "\\") || strings.ContainsRune(rel, 0) {
		return "", fmt.Errorf("path must be repo-relative: %q", rel)
	}
	clean := path.Clean(rel)
	if clean == "." || clean == ".." || clean == "" || strings.HasPrefix(clean, "../") {
		return "", fmt.Errorf("path escapes repo root: %q", rel)
	}
	if !studioTextFile(clean) {
		return "", fmt.Errorf("unsupported file type: %s", clean)
	}

	abs := studioResolvePath(filepath.Join(root, filepath.FromSlash(clean)))
	if abs != root && !strings.HasPrefix(abs, root+string(os.PathSeparator)) {
		return "", fmt.Errorf("path escapes repo root: %q", rel)
	}
	return abs, nil
}

func studioFileFrom(repoID, rel string, data []byte) studioFile {
	return studioFile{
		Repo: repoID, Path: rel, Content: string(data),
		Version: studioVersion(data), Size: len(data),
	}
}

func studioError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, studioWriteResult{Error: message})
}

func studioReadHandler(repos []RepoConfig) http.HandlerFunc {
	return studioReadHandlerFor(staticRepos(repos))
}

func studioReadHandlerFor(resolve repoResolver) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		repoID, rel := r.PathValue("repo"), r.PathValue("path")
		abs, err := studioResolveFile(resolve(r), repoID, rel)
		if err != nil {
			studioError(w, http.StatusBadRequest, err.Error())
			return
		}
		info, err := os.Stat(abs)
		if err != nil || !info.Mode().IsRegular() {
			studioError(w, http.StatusNotFound, "file not found: "+rel)
			return
		}
		if info.Size() > studioMaxFileBytes {
			studioError(w, http.StatusRequestEntityTooLarge, "file exceeds 2 MiB")
			return
		}
		data, err := os.ReadFile(abs)
		if err != nil {
			studioError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if bytes.IndexByte(data, 0) >= 0 {
			studioError(w, http.StatusUnsupportedMediaType, "file is not text")
			return
		}
		writeJSON(w, http.StatusOK, studioFileFrom(repoID, rel, data))
	}
}

// A single mutex serialises read-compare-write per daemon process. The write is
// atomic via same-directory temp + rename, so readers never see a partial file.
var studioWriteMu sync.Mutex

func studioWriteHandler(repos []RepoConfig) http.HandlerFunc {
	return studioWriteHandlerFor(staticRepos(repos))
}

func studioWriteHandlerFor(resolve repoResolver) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		repoID, rel := r.PathValue("repo"), r.PathValue("path")
		abs, err := studioResolveFile(resolve(r), repoID, rel)
		if err != nil {
			studioError(w, http.StatusBadRequest, err.Error())
			return
		}
		var request studioWriteRequest
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, studioMaxFileBytes+4096))
		if err := decoder.Decode(&request); err != nil {
			studioError(w, http.StatusBadRequest, "invalid write payload")
			return
		}
		data := []byte(request.Content)
		if len(data) > studioMaxFileBytes {
			studioError(w, http.StatusRequestEntityTooLarge, "file exceeds 2 MiB")
			return
		}
		if bytes.IndexByte(data, 0) >= 0 {
			studioError(w, http.StatusUnsupportedMediaType, "file is not text")
			return
		}

		studioWriteMu.Lock()
		defer studioWriteMu.Unlock()
		current, readErr := os.ReadFile(abs)
		currentVersion := ""
		if readErr == nil {
			currentVersion = studioVersion(current)
		} else if !os.IsNotExist(readErr) {
			studioError(w, http.StatusInternalServerError, readErr.Error())
			return
		}
		if currentVersion != request.BaseVersion {
			result := studioWriteResult{Conflict: true, Error: "file changed on disk"}
			if readErr == nil && !bytes.Contains(current, []byte{0}) {
				currentFile := studioFileFrom(repoID, rel, current)
				result.Current = &currentFile
			}
			writeJSON(w, http.StatusConflict, result)
			return
		}

		temp, err := os.CreateTemp(filepath.Dir(abs), ".rls-studio-*")
		if err != nil {
			studioError(w, http.StatusInternalServerError, err.Error())
			return
		}
		tempName := temp.Name()
		defer func() { _ = os.Remove(tempName) }()
		if _, err := temp.Write(data); err != nil {
			_ = temp.Close()
			studioError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if err := temp.Chmod(0o644); err != nil {
			_ = temp.Close()
			studioError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if err := temp.Close(); err != nil {
			studioError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if err := os.Rename(tempName, abs); err != nil {
			studioError(w, http.StatusInternalServerError, err.Error())
			return
		}
		written := studioFileFrom(repoID, rel, data)
		writeJSON(w, http.StatusOK, studioWriteResult{OK: true, File: written})
	}
}
