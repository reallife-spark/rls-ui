package main

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseOpenCodeUpstream(t *testing.T) {
	empty, err := parseOpenCodeUpstream("  ")
	if err != nil || empty != nil {
		t.Fatalf("empty baseUrl = %v, %v; want nil, nil", empty, err)
	}
	valid, err := parseOpenCodeUpstream("http://localhost:4096/")
	if err != nil || valid == nil || valid.Host != "localhost:4096" || valid.Path != "" {
		t.Fatalf("loopback baseUrl = %v, %v", valid, err)
	}
	for _, raw := range []string{
		"https://example.test",
		"http://user:pass@127.0.0.1:4096",
		"http://127.0.0.1:4096/prefix",
		"ftp://127.0.0.1:4096",
	} {
		if got, err := parseOpenCodeUpstream(raw); err == nil || got != nil {
			t.Errorf("baseUrl %q accepted: %v, %v", raw, got, err)
		}
	}
}

func TestLoadOpenCodeUpstreamMissingFileIsOptional(t *testing.T) {
	upstream, err := loadOpenCodeUpstream(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil || upstream != nil {
		t.Fatalf("missing config = %v, %v; want nil, nil", upstream, err)
	}
}

func TestLoadOpenCodeUpstreamReadsConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "daemon.json")
	body := `{"repos":[],"opencode":{"baseUrl":"http://127.0.0.1:4096"}}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	upstream, err := loadOpenCodeUpstream(path)
	if err != nil || upstream == nil || upstream.Host != "127.0.0.1:4096" {
		t.Fatalf("loaded upstream = %v, %v", upstream, err)
	}
}

func TestOpenCodeHandlerProxiesAPIAndSSE(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/event" {
			t.Errorf("upstream path = %q, want /api/event", r.URL.Path)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "data: {\"type\":\"session.text.delta\"}\n\n")
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
	}))
	defer upstream.Close()

	parsed, err := parseOpenCodeUpstream(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/opencode/api/event", nil)
	req.Header.Set("Origin", "http://127.0.0.1:5173")
	rec := httptest.NewRecorder()
	withLoopbackCORS(opencodeHandler(parsed)).ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "session.text.delta") {
		t.Errorf("body = %q, want the SSE payload", rec.Body.String())
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "http://127.0.0.1:5173" {
		t.Errorf("CORS origin = %q", got)
	}
}

func TestOpenCodeHandlerRejectsNonAPIPaths(t *testing.T) {
	parsed, err := parseOpenCodeUpstream("http://127.0.0.1:4096")
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	opencodeHandler(parsed).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/opencode/other", nil))
	if rec.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404", rec.Code)
	}
}

func TestParseOpenCodeUIAddr(t *testing.T) {
	for _, raw := range []string{"", "   "} {
		if got, err := parseOpenCodeUIAddr(raw); err != nil || got != "" {
			t.Fatalf("empty uiProxyAddr %q = %q, %v; want empty, nil", raw, got, err)
		}
	}
	if got, err := parseOpenCodeUIAddr("127.0.0.1:8788"); err != nil || got != "127.0.0.1:8788" {
		t.Fatalf("loopback uiProxyAddr = %q, %v", got, err)
	}
	for _, raw := range []string{"0.0.0.0:8788", "example.test:8788", "127.0.0.1", "http://127.0.0.1:8788"} {
		if got, err := parseOpenCodeUIAddr(raw); err == nil || got != "" {
			t.Errorf("uiProxyAddr %q accepted: %q, %v", raw, got, err)
		}
	}
}

func TestLoadOpenCodeUIAddr(t *testing.T) {
	missing, err := loadOpenCodeUIAddr(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil || missing != "" {
		t.Fatalf("missing config = %q, %v; want empty, nil", missing, err)
	}
	path := filepath.Join(t.TempDir(), "daemon.json")
	body := `{"opencode":{"uiProxyAddr":"127.0.0.1:8788"}}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := loadOpenCodeUIAddr(path)
	if err != nil || got != "127.0.0.1:8788" {
		t.Fatalf("loaded uiProxyAddr = %q, %v", got, err)
	}
}

func TestParseOpenCodeUIURL(t *testing.T) {
	for _, raw := range []string{"", "   "} {
		if got, err := parseOpenCodeUIURL(raw); err != nil || got != "" {
			t.Fatalf("empty uiUrl %q = %q, %v; want empty, nil", raw, got, err)
		}
	}
	if got, err := parseOpenCodeUIURL("https://real-life.dev:8443/"); err != nil || got != "https://real-life.dev:8443/" {
		t.Fatalf("public uiUrl = %q, %v", got, err)
	}
	for _, raw := range []string{"real-life.dev", "ftp://example.test/", "https://user:pass@example.test/"} {
		if got, err := parseOpenCodeUIURL(raw); err == nil || got != "" {
			t.Errorf("uiUrl %q accepted: %q, %v", raw, got, err)
		}
	}
}

func TestLoadOpenCodeUIURL(t *testing.T) {
	missing, err := loadOpenCodeUIURL(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil || missing != "" {
		t.Fatalf("missing config = %q, %v; want empty, nil", missing, err)
	}
	path := filepath.Join(t.TempDir(), "daemon.json")
	body := `{"opencode":{"uiProxyAddr":"127.0.0.1:8788","uiUrl":"https://real-life.dev:8443/"}}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := loadOpenCodeUIURL(path)
	if err != nil || got != "https://real-life.dev:8443/" {
		t.Fatalf("loaded uiUrl = %q, %v", got, err)
	}
}

func TestOpenCodeUIHandlerProxiesRootAssetsAndAPI(t *testing.T) {
	var gotOrigin string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != "opencode" || pass != "secret" {
			t.Errorf("basic auth = %q/%q/%v; want opencode/secret/true", user, pass, ok)
		}
		gotOrigin = r.Header.Get("Origin")
		switch r.URL.Path {
		case "/":
			_, _ = io.WriteString(w, "<html>ui</html>")
		case "/_assets/app.js":
			_, _ = io.WriteString(w, "console.log(1)")
		case "/api/session":
			_, _ = io.WriteString(w, "[]")
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	parsed, err := parseOpenCodeUpstream(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	handler := opencodeUIHandler(parsed, "secret")
	for _, tc := range []struct{ path, want string }{
		{"/", "ui"},
		{"/_assets/app.js", "console.log(1)"},
		{"/api/session", "[]"},
	} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.path, nil))
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), tc.want) {
			t.Errorf("%s = %d %q; want 200 containing %q", tc.path, rec.Code, rec.Body.String(), tc.want)
		}
	}
	if gotOrigin != upstream.URL {
		t.Errorf("upstream Origin = %q, want %q", gotOrigin, upstream.URL)
	}
}

func TestOpenCodeUIHandlerRewritesUpstreamLocation(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://"+r.Host+"/new-session", http.StatusFound)
	}))
	defer upstream.Close()

	parsed, err := parseOpenCodeUpstream(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	opencodeUIHandler(parsed, "").ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d, want 302", rec.Code)
	}
	if got := rec.Header().Get("Location"); got != "/new-session" {
		t.Errorf("Location = %q, want /new-session", got)
	}
}

func TestOpenCodeUIHandlerReturnsBadGateway(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	parsed, err := parseOpenCodeUpstream(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	upstream.Close()

	rec := httptest.NewRecorder()
	opencodeUIHandler(parsed, "").ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502", rec.Code)
	}
}

func TestLoopbackCORSAnswersPreflight(t *testing.T) {
	req := httptest.NewRequest(http.MethodOptions, "/opencode/api/session", nil)
	req.Header.Set("Origin", "http://localhost:5173")
	req.Header.Set("Access-Control-Request-Method", "POST")
	rec := httptest.NewRecorder()
	withLoopbackCORS(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("preflight should not reach the mux handler")
	})).ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Errorf("status = %d, want 204", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Methods"); !strings.Contains(got, "POST") {
		t.Errorf("allow-methods = %q, want POST", got)
	}
}

var errNoUpstream = errors.New("no upstream")

func TestOpencodeHandlerForResolvesPerRequest(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/info" {
			t.Fatalf("upstream path = %s", r.URL.Path)
		}
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()
	parsed, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	handler := opencodeHandlerFor(func(*http.Request) (*url.URL, string, error) { return parsed, "", nil })
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/opencode/api/info", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != `{"ok":true}` {
		t.Fatalf("status = %d body = %s", rec.Code, rec.Body.String())
	}
	handler = opencodeHandlerFor(func(*http.Request) (*url.URL, string, error) { return nil, "", errNoUpstream })
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/opencode/api/info", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d", rec.Code)
	}
}
