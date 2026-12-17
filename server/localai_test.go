package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadLocalAIConfig(t *testing.T) {
	dir := t.TempDir()
	write := func(body string) string {
		path := filepath.Join(dir, "daemon.json")
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		return path
	}

	path := write(`{"localAi":{"baseUrl":"http://127.0.0.1:11434/","model":"qwen","models":{"gemma":"qwen"},"device":"raxxar"}}`)
	cfg, err := loadLocalAIConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg == nil || cfg.BaseURL != "http://127.0.0.1:11434" || cfg.resolveModel("gemma") != "qwen" || cfg.Device != "raxxar" {
		t.Fatalf("unexpected config: %+v", cfg)
	}

	path = write(`{"localAi":{"baseUrl":""}}`)
	cfg, err = loadLocalAIConfig(path)
	if err != nil || cfg != nil {
		t.Fatalf("empty baseUrl should disable the adapter: %+v %v", cfg, err)
	}

	path = write(`{"localAi":{"baseUrl":"ftp://example"}}`)
	if _, err := loadLocalAIConfig(path); err == nil {
		t.Fatal("expected an invalid-scheme error")
	}
}

func TestLocalAIHandlers(t *testing.T) {
	var calls []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		calls = append(calls, r.Method+" "+r.URL.Path+" "+string(body))
		switch r.URL.Path {
		case "/api/tags":
			_, _ = w.Write([]byte(`{"models":[{"name":"m1"},{"name":"m2"}]}`))
		case "/api/chat":
			_, _ = w.Write([]byte(`{"message":{"content":"hello"}}`))
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	defer upstream.Close()

	cfg := &LocalAIConfig{
		BaseURL: upstream.URL,
		Model:   "default",
		Models:  map[string]string{"gemma": "mapped-gemma"},
		Device:  "test-host",
	}
	client := localAIClient()

	t.Run("status", func(t *testing.T) {
		rec := httptest.NewRecorder()
		localAIStatusHandler(cfg, client).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/local-ai/status", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
		}
		var payload localAIStatusResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
			t.Fatal(err)
		}
		if !payload.OK || payload.Backend != "ollama" || payload.Device != "test-host" || len(payload.Models) != 2 {
			t.Fatalf("unexpected status: %+v", payload)
		}
	})

	t.Run("chat", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/local-ai/chat",
			strings.NewReader(`{"modelId":"gemma","text":"hi"}`))
		localAIChatHandler(cfg, client).ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("chat = %d, body = %s", rec.Code, rec.Body.String())
		}
		var payload localAIChatResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
			t.Fatal(err)
		}
		if payload.Text != "hello" {
			t.Fatalf("text = %q", payload.Text)
		}
	})

	t.Run("chat rejects empty text", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/local-ai/chat",
			strings.NewReader(`{"modelId":"gemma","text":"  "}`))
		localAIChatHandler(cfg, client).ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("chat = %d", rec.Code)
		}
	})

	t.Run("model actions use the mapped name", func(t *testing.T) {
		for name, handler := range map[string]http.HandlerFunc{
			"download": localAIDownloadHandler(cfg, client),
			"load":     localAILoadHandler(cfg, client),
		} {
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, "/local-ai/models/"+name,
				strings.NewReader(`{"modelId":"gemma"}`))
			handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s = %d, body = %s", name, rec.Code, rec.Body.String())
			}
		}
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodDelete, "/local-ai/models/gemma", nil)
		req.SetPathValue("modelId", "gemma")
		localAIDeleteHandler(cfg, client).ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("delete = %d, body = %s", rec.Code, rec.Body.String())
		}
	})

	if len(calls) < 5 {
		t.Fatalf("expected upstream calls, got %v", calls)
	}
}

func TestLocalAIChatStreamHandler(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		_, _ = io.WriteString(w, `{"message":{"content":"hel"}}`+"\n")
		_, _ = io.WriteString(w, `{"message":{"content":"lo"}}`+"\n")
		_, _ = io.WriteString(w, `{"message":{"tool_calls":[{"function":{"name":"lookup","arguments":{"q":"x"}}}]}}`+"\n")
		_, _ = io.WriteString(w, `{"done":true,"eval_count":3}`+"\n")
	}))
	defer upstream.Close()
	cfg := &LocalAIConfig{BaseURL: upstream.URL, Model: "default", Models: map[string]string{}}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/local-ai/chat/stream",
		strings.NewReader(`{"modelId":"default","text":"hi"}`))
	localAIChatStreamHandler(cfg, localAIClient(), nil, nil).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("stream = %d, body = %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "text/event-stream" {
		t.Fatalf("content-type = %q", got)
	}
	body := rec.Body.String()
	if !strings.Contains(body, `data: {"text":"hel"}`) || !strings.Contains(body, `data: {"text":"lo"}`) ||
		!strings.Contains(body, `"status":"generating"`) || !strings.Contains(body, `"tool"`) ||
		!strings.Contains(body, `"status":"done"`) || !strings.Contains(body, `"output":3`) ||
		!strings.Contains(body, "data: [DONE]") {
		t.Fatalf("unexpected stream body: %s", body)
	}
}

func TestLocalAIToolLoop(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "note.txt"), []byte("hello from repo"), 0o644); err != nil {
		t.Fatal(err)
	}
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		calls++
		if calls == 1 {
			if !strings.Contains(string(body), `"tools"`) {
				t.Errorf("first round did not send tools: %s", body)
			}
			_, _ = io.WriteString(w, `{"message":{"tool_calls":[{"function":{"name":"read_repo_file","arguments":{"repo":"test","path":"note.txt"}}}]},"done":true}`+"\n")
			return
		}
		if !strings.Contains(string(body), `"role":"tool"`) || !strings.Contains(string(body), "hello from repo") {
			t.Errorf("second round did not include the tool result: %s", body)
		}
		_, _ = io.WriteString(w, `{"message":{"content":"answer"},"done":true,"eval_count":2}`+"\n")
	}))
	defer upstream.Close()
	cfg := &LocalAIConfig{BaseURL: upstream.URL, Model: "m", Models: map[string]string{}, Tools: true, MaxToolRounds: 2}
	repos := []RepoConfig{{ID: "test", Label: "test", Root: dir}}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/local-ai/chat/stream",
		strings.NewReader(`{"modelId":"m","text":"read note"}`))
	localAIChatStreamHandler(cfg, localAIClient(), repos, nil).ServeHTTP(rec, req)
	body := rec.Body.String()
	if !strings.Contains(body, `"tool"`) || !strings.Contains(body, "hello from repo") ||
		!strings.Contains(body, `"text":"answer"`) {
		t.Fatalf("unexpected tool-loop stream: %s", body)
	}
}
