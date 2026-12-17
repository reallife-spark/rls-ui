package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func tokenizeFixture(t *testing.T, script string) (*tokenizeSettings, string) {
	t.Helper()
	dir := t.TempDir()
	helper := filepath.Join(dir, "tokenize.sh")
	if err := os.WriteFile(helper, []byte(script), 0o755); err != nil {
		t.Fatalf("write helper: %v", err)
	}
	tokenizer := filepath.Join(dir, "tokenizer.json")
	if err := os.WriteFile(tokenizer, []byte(`{"version":"1.0"}`), 0o644); err != nil {
		t.Fatalf("write tokenizer: %v", err)
	}
	config := filepath.Join(dir, "daemon.json")
	body := `{"tokenize":{"python":"/bin/sh","helper":"` + helper + `","models":{"qwen3-coder-30b-262k":"qwen"},"tokenizers":{"qwen":{"path":"` + tokenizer + `","id":"Qwen/Qwen3-Coder-30B-A3B-Instruct"}}}}`
	if err := os.WriteFile(config, []byte(body), 0o644); err != nil {
		t.Fatalf("write config: %v", err)
	}
	settings, err := loadTokenizeConfig(config)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if settings == nil {
		t.Fatal("load config returned nil")
	}
	return settings, config
}

func TestLoadTokenizeConfigRequiresUsableBackend(t *testing.T) {
	if got, err := loadTokenizeConfig(filepath.Join(t.TempDir(), "missing.json")); err != nil || got != nil {
		t.Fatalf("missing config = %v, %v; want nil, nil", got, err)
	}

	settings, _ := tokenizeFixture(t, "#!/bin/sh\ncat >/dev/null\nprintf '{\"ok\":true,\"tokens\":1}\\n'\n")
	if settings.Python != "/bin/sh" || settings.Helper == "" {
		t.Fatalf("settings = %+v", settings)
	}
}

func TestNormalizeTokenizeModelStripsProvider(t *testing.T) {
	settings, _ := tokenizeFixture(t, "#!/bin/sh\ncat >/dev/null\nprintf '{\"ok\":true,\"tokens\":1}\\n'\n")
	for _, model := range []string{"qwen3-coder-30b-262k", "agx64/qwen3-coder-30b-262k", "opencode-go/qwen3-coder-30b-262k"} {
		name, backend, ok := settings.normalizeTokenizeModel(model)
		if !ok || name != "qwen3-coder-30b-262k" || backend.ID == "" {
			t.Errorf("normalize(%q) = %q, %+v, %v", model, name, backend, ok)
		}
	}
	if _, _, ok := settings.normalizeTokenizeModel("unknown-model"); ok {
		t.Fatal("unknown model should not normalize")
	}
}

func TestTokenizeHandlerReturnsExactCount(t *testing.T) {
	settings, _ := tokenizeFixture(t, "#!/bin/sh\ntext=$(cat)\nprintf '{\"ok\":true,\"tokens\":%s}\\n' \"${#text}\"\n")
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/tokenize", strings.NewReader(`{"model":"agx64/qwen3-coder-30b-262k","text":"hello"}`))
	tokenizeHandler(settings)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	var body tokenizeResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !body.OK || body.Tokens != 5 || body.Bytes != 5 || body.Chars != 5 {
		t.Fatalf("body = %+v", body)
	}
	if body.Tokenizer != "Qwen/Qwen3-Coder-30B-A3B-Instruct" || body.Model != "qwen3-coder-30b-262k" {
		t.Fatalf("identity = %+v", body)
	}
}

func TestTokenizeHandlerRejectsUnsupportedModelAndOversize(t *testing.T) {
	settings, _ := tokenizeFixture(t, "#!/bin/sh\ncat >/dev/null\nprintf '{\"ok\":true,\"tokens\":1}\\n'\n")

	rec := httptest.NewRecorder()
	tokenizeHandler(settings)(rec, httptest.NewRequest(http.MethodPost, "/api/tokenize", strings.NewReader(`{"model":"nope","text":"x"}`)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("unsupported status = %d", rec.Code)
	}

	big := bytes.Repeat([]byte("a"), tokenizeMaxTextBytes+1)
	payload, _ := json.Marshal(tokenizeRequest{Model: "qwen3-coder-30b-262k", Text: string(big)})
	rec = httptest.NewRecorder()
	tokenizeHandler(settings)(rec, httptest.NewRequest(http.MethodPost, "/api/tokenize", bytes.NewReader(payload)))
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversize status = %d", rec.Code)
	}
}

func TestTokenizeHandlerMapsHelperFailure(t *testing.T) {
	settings, _ := tokenizeFixture(t, "#!/bin/sh\ncat >/dev/null\nprintf '{\"ok\":false,\"error\":\"no backend\"}\\n'\n")
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/tokenize", strings.NewReader(`{"model":"qwen3-coder-30b-262k","text":"x"}`))
	tokenizeHandler(settings)(rec, req)
	if rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "no backend") {
		t.Fatalf("status = %d body = %s", rec.Code, rec.Body.String())
	}
}
