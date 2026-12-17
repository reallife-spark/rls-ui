package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
)

const (
	treeDepth     = 4
	treeMaxNodes  = 2000
	dirMaxEntries = 5000
)

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

type repoResolver func(*http.Request) []RepoConfig

func staticRepos(repos []RepoConfig) repoResolver {
	return func(*http.Request) []RepoConfig { return repos }
}

func reposHandler(repos []RepoConfig) http.HandlerFunc {
	return reposHandlerFor(staticRepos(repos))
}

func reposHandlerFor(resolve repoResolver) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, listRepos(resolve(r)))
	}
}

func repoTreeHandler(repos []RepoConfig) http.HandlerFunc {
	return repoTreeHandlerFor(staticRepos(repos))
}

func repoTreeHandlerFor(resolve repoResolver) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		repo, ok := findRepo(resolve(r), id)
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown repo: " + id})
			return
		}
		tree, err := buildTree(repo.Root, treeDepth, treeMaxNodes)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, tree)
	}
}

// dirListing is the one-level response for the lazy phone Files pane. It keeps
// the tree endpoint unchanged for the desktop explorer and Graph.
type dirListing struct {
	Path      string     `json:"path"`
	Entries   []FileNode `json:"entries"`
	Truncated bool       `json:"truncated"`
}

func repoDirHandler(repos []RepoConfig) http.HandlerFunc {
	return repoDirHandlerFor(staticRepos(repos))
}

func repoDirHandlerFor(resolve repoResolver) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		repo, ok := findRepo(resolve(r), id)
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown repo: " + id})
			return
		}
		rel := r.URL.Query().Get("path")
		if !isRepoRelativePath(rel) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid path: " + rel})
			return
		}
		entries, truncated, err := readDirListing(repo.Root, rel, dirMaxEntries)
		if err != nil {
			status := http.StatusInternalServerError
			switch {
			case errors.Is(err, errRepoPathInvalid), errors.Is(err, errRepoPathOutsideRoot):
				status = http.StatusBadRequest
			case errors.Is(err, errRepoPathNotDirectory), errors.Is(err, os.ErrNotExist):
				status = http.StatusNotFound
			}
			writeJSON(w, status, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, dirListing{Path: rel, Entries: entries, Truncated: truncated})
	}
}
