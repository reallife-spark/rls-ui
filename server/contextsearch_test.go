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

func writeConfig(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "daemon.json")
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestLoadContextSearchConfig(t *testing.T) {
	cfg, err := loadContextSearchConfig(writeConfig(t,
		`{"contextSearch":{"enabled":true,"url":"http://127.0.0.1:8791/","limit":4,"timeoutMs":0}}`))
	if err != nil {
		t.Fatal(err)
	}
	if cfg == nil || cfg.URL != "http://127.0.0.1:8791" || cfg.Limit != 4 || cfg.TimeoutMs != 15000 {
		t.Fatalf("unexpected config: %+v", cfg)
	}

	for _, body := range []string{
		`{"contextSearch":{"enabled":false,"url":"http://127.0.0.1:8791"}}`,
		`{"contextSearch":{"enabled":true,"url":""}}`,
		`{}`,
	} {
		cfg, err := loadContextSearchConfig(writeConfig(t, body))
		if err != nil || cfg != nil {
			t.Fatalf("%s should disable retrieval: %+v %v", body, cfg, err)
		}
	}

	for _, body := range []string{
		`{"contextSearch":{"enabled":true,"url":"ftp://example"}}`,
		`{"contextSearch":{"enabled":true,"url":"http://user:pw@127.0.0.1:8791"}}`,
	} {
		if _, err := loadContextSearchConfig(writeConfig(t, body)); err == nil {
			t.Fatalf("%s should be rejected", body)
		}
	}
}

func TestNormaliseContextOptions(t *testing.T) {
	opts := normaliseContextOptions(nil)
	if opts.Rag != ragOff || opts.Cag != cagOff || opts.Fusion != fusionFused {
		t.Fatalf("defaults must be inert: %+v", opts)
	}

	opts = normaliseContextOptions(&ContextOptions{
		Rag: "sideways", Cag: "everything", Fusion: "melted",
		Scope:   []string{"home", "galaxy", "home"},
		Sources: []string{"device"},
	})
	if opts.Rag != ragOff || opts.Cag != cagOff || opts.Fusion != fusionFused {
		t.Fatalf("unknown values must fall back: %+v", opts)
	}
	if strings.Join(opts.Scope, ",") != "home" {
		t.Fatalf("scope should be filtered and deduped: %v", opts.Scope)
	}
	if containsValue(opts.Sources, "repo") {
		t.Fatalf("an inert mode must not invent a source: %v", opts.Sources)
	}

	opts = normaliseContextOptions(&ContextOptions{Rag: ragPrefetch, Sources: []string{"device"}})
	if !containsValue(opts.Sources, "repo") {
		t.Fatalf("an active rag mode must keep a repo source: %v", opts.Sources)
	}

	opts = normaliseContextOptions(&ContextOptions{
		Rag: ragHybrid, Cag: cagSpine, Fusion: fusionDual,
		Sources: []string{"home"}, Budget: 500, Limit: 3, Repo: "rls-ui",
	})
	if opts.Rag != ragHybrid || opts.Cag != cagSpine || opts.Fusion != fusionDual {
		t.Fatalf("valid values must survive: %+v", opts)
	}
	if opts.Budget != 500 || opts.Limit != 3 || opts.Repo != "rls-ui" {
		t.Fatalf("scalars must survive: %+v", opts)
	}
}

func TestBuildContextPrefixModes(t *testing.T) {
	root := t.TempDir()
	for name, body := range map[string]string{
		"AGENTS.md":                "# rules\nstable rules\n",
		"00_System/CONTEXT.md":     "context body\n",
		"MEMORY.md":                "memory body\n",
		"02_Daily/hot.md":          "hot body\n",
		"02_Daily/PLAN.md":         "plan body\n",
		"00_System/MISSION.md":     "mission body\n",
		"00_System/INTENT.md":      "intent body\n",
		"00_System/vault-agent.md": "write rules\n",
	} {
		abs := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(abs, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	repos := []RepoConfig{{ID: "demo", Root: root}}

	spine, err := buildContextPrefix(repos, "demo", cagSpine, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(spine.Text, "stable rules") || spine.Mode != cagSpine {
		t.Fatalf("spine prefix should carry the rules file: %+v", spine)
	}
	if spine.Tokens <= 0 || !strings.HasPrefix(spine.Text, "WORKSPACE CONTEXT") {
		t.Fatalf("prefix shape: %+v", spine)
	}

	profile, err := buildContextPrefix(repos, "demo", cagProfile, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(profile.Text, "mission body") || strings.Contains(profile.Text, "### AGENTS.md") {
		t.Fatalf("profile mode must read the other group: %+v", profile.Files)
	}

	if _, err := buildContextPrefix(repos, "demo", "nonsense", 2000); err == nil {
		t.Fatal("an unknown mode must fail")
	}
	if _, err := buildContextPrefix(repos, "missing", cagSpine, 2000); err == nil {
		t.Fatal("an unknown repo must fail")
	}
}

func TestBuildContextPrefixIsStable(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"AGENTS.md", "CONTEXT.md", "MEMORY.md"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("body of "+name+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	repos := []RepoConfig{{ID: "demo", Root: root}}
	first, err := buildContextPrefix(repos, "demo", cagSpine, 2000)
	if err != nil {
		t.Fatal(err)
	}
	second, err := buildContextPrefix(repos, "demo", cagSpine, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if first.Text != second.Text {
		t.Fatal("the cached prefix must be byte-identical across turns")
	}
}

func TestBuildContextPrefixHonoursBudget(t *testing.T) {
	root := t.TempDir()
	body := strings.Repeat("x", 40000)
	if err := os.WriteFile(filepath.Join(root, "AGENTS.md"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	repos := []RepoConfig{{ID: "demo", Root: root}}
	prefix, err := buildContextPrefix(repos, "demo", cagSpine, 500)
	if err != nil {
		t.Fatal(err)
	}
	if prefix.Tokens > 700 {
		t.Fatalf("prefix overran the budget: %d tokens", prefix.Tokens)
	}
	if !strings.Contains(prefix.Text, "truncated") {
		t.Fatal("an oversized file should be truncated, not dropped")
	}
}

func TestFormatHitsAndCitations(t *testing.T) {
	hits := []ContextHit{
		{Path: "a.md", LineStart: 3, LineEnd: 9, Heading: "Intro", Snippet: "alpha"},
		{Path: "b.go", LineStart: 12, LineEnd: 14, Snippet: "beta"},
	}
	text := formatHits(hits, 4000)
	if !strings.Contains(text, "[RAG:a.md:3]") || !strings.Contains(text, "(Intro)") {
		t.Fatalf("missing citation or heading: %s", text)
	}
	if strings.Contains(text, "RAG:b.go") && strings.Index(text, "RAG:a.md") > strings.Index(text, "RAG:b.go") {
		t.Fatal("order should follow the ranking")
	}
	if got := citationList(hits); !strings.Contains(got, "[RAG:b.go:12]") {
		t.Fatalf("citation list: %s", got)
	}
	if got := formatHits(nil, 4000); got != "" {
		t.Fatalf("no hits should render nothing: %q", got)
	}
	clipped := formatHits(hits, 20)
	if len(clipped) > 60 {
		t.Fatalf("budget must bound the evidence block: %q", clipped)
	}
}

// fakeBridge answers one JSON-RPC tools/call the way bin/home-index-mcp does.
func fakeBridge(t *testing.T, hits []ContextHit) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			w.Write([]byte(`{"ok":true}`))
			return
		}
		var msg map[string]any
		if err := json.NewDecoder(r.Body).Decode(&msg); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if msg["method"] != "tools/call" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		payload, _ := json.Marshal(map[string]any{"mode": "lexical", "results": hits})
		_ = json.NewEncoder(w).Encode(map[string]any{
			"jsonrpc": "2.0",
			"id":      msg["id"],
			"result":  map[string]any{"content": []map[string]string{{"type": "text", "text": string(payload)}}},
		})
	}))
}

func TestContextSearchHandlerUsesBridge(t *testing.T) {
	server := fakeBridge(t, []ContextHit{{ChunkID: "c1", Path: "notes.md", LineStart: 4, LineEnd: 6, Snippet: "gamma"}})
	defer server.Close()
	client := newContextSearchClient(ContextSearchConfig{Enabled: true, URL: server.URL, Limit: 5})

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/context/search",
		strings.NewReader(`{"query":"where is gamma","context":{"repo":"demo"}}`))
	contextSearchHandler(client, []RepoConfig{{ID: "demo", Root: t.TempDir()}}).ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Mode   string       `json:"mode"`
		Hits   []ContextHit `json:"hits"`
		Text   string       `json:"text"`
		Count  int          `json:"count"`
		Degrad bool         `json:"degraded"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Mode != "hybrid" || body.Count != 1 || len(body.Hits) != 1 || body.Degrad {
		t.Fatalf("unexpected payload: %+v", body)
	}
	if !strings.Contains(body.Text, "[RAG:notes.md:4]") {
		t.Fatalf("evidence text must cite the hit: %q", body.Text)
	}
}

func TestContextSearchHandlerDegradesToRepo(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "doc.md"), []byte("the delta value is 7\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// A bridge that always fails: the repo scan must still answer.
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer broken.Close()
	client := newContextSearchClient(ContextSearchConfig{Enabled: true, URL: broken.URL, Limit: 5})

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/context/search",
		strings.NewReader(`{"query":"delta","context":{"repo":"demo","sources":["repo"]}}`))
	contextSearchHandler(client, []RepoConfig{{ID: "demo", Root: root}}).ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("a degradation must not fail the turn: %d %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Mode     string `json:"mode"`
		Degraded bool   `json:"degraded"`
		Text     string `json:"text"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Mode != "repo-fallback" || !body.Degraded {
		t.Fatalf("expected the repo fallback: %+v", body)
	}
	if !strings.Contains(body.Text, "[RAG:doc.md:1]") {
		t.Fatalf("fallback must cite the local file: %q", body.Text)
	}
}

func TestContextPrefixHandler(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "AGENTS.md"), []byte("rules here\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	repos := []RepoConfig{{ID: "demo", Root: root}}

	rec := httptest.NewRecorder()
	contextPrefixHandler(repos).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/context/prefix",
		strings.NewReader(`{"repo":"demo","cag":"spine"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var prefix ContextPrefix
	if err := json.Unmarshal(rec.Body.Bytes(), &prefix); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prefix.Text, "rules here") || prefix.Mode != cagSpine {
		t.Fatalf("unexpected prefix: %+v", prefix)
	}

	rec = httptest.NewRecorder()
	contextPrefixHandler(repos).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/context/prefix",
		strings.NewReader(`{"repo":"demo","cag":"off"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "rules here") {
		t.Fatal("cag=off must not read any file")
	}
}

func TestSearchToolDefinitionsFollowSources(t *testing.T) {
	names := func(tools []map[string]any) map[string]bool {
		out := map[string]bool{}
		for _, tool := range tools {
			function, _ := tool["function"].(map[string]any)
			name, _ := function["name"].(string)
			out[name] = true
		}
		return out
	}

	only := names(searchToolDefinitions([]string{"repo"}))
	if !only["search_repo"] || only["search_knowledge_base"] {
		t.Fatalf("repo-only sources: %v", only)
	}
	home := names(searchToolDefinitions([]string{"home"}))
	if home["search_repo"] || !home["search_knowledge_base"] {
		t.Fatalf("home-only sources: %v", home)
	}
	all := names(searchToolDefinitions([]string{"repo", "home", "device"}))
	if !all["search_repo"] || !all["search_knowledge_base"] {
		t.Fatalf("combined sources: %v", all)
	}
	if len(searchToolDefinitions(nil)) != 0 {
		t.Fatal("no sources means no tools")
	}
}

func TestBudgetHelpers(t *testing.T) {
	if got := cagBudget(4000); got != 2200 {
		t.Fatalf("cag budget: %d", got)
	}
	if got := cagBudget(0); got != defaultContextBudget*55/100 {
		t.Fatalf("cag default budget: %d", got)
	}
	if got := evidenceChars(4000); got != 4200 {
		t.Fatalf("evidence chars: %d", got)
	}
	if cagBudget(100) <= 0 || evidenceChars(100) <= 0 {
		t.Fatal("small windows must still produce positive budgets")
	}
}
