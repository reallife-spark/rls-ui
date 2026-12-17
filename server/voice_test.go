package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestSanitizeForSpeechMatchesCrossRepoFixture(t *testing.T) {
	input := "### Title\n**bold**\n```go\nsecret-code\n```"
	want := "Title\nbold\n Code block omitted."
	if got := sanitizeForSpeech(input); got != want {
		t.Fatalf("sanitizeForSpeech() = %q, want %q", got, want)
	}
}

func TestLoadVoiceConfigRequiresEnabledURL(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "daemon.json")
	write := func(body string) {
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(`{}`)
	cfg, err := loadVoiceConfig(path)
	if err != nil || cfg != nil {
		t.Fatalf("absent voice = %+v, %v; want nil, nil", cfg, err)
	}
	write(`{"voice":{"enabled":false,"piperUrl":"http://127.0.0.1:1020"}}`)
	cfg, err = loadVoiceConfig(path)
	if err != nil || cfg != nil {
		t.Fatalf("disabled voice = %+v, %v; want nil, nil", cfg, err)
	}
	write(`{"voice":{"enabled":true,"piperUrl":" http://127.0.0.1:1020/ "}}`)
	cfg, err = loadVoiceConfig(path)
	if err != nil || cfg == nil || cfg.PiperURL != "http://127.0.0.1:1020" {
		t.Fatalf("enabled voice = %+v, %v; want trimmed URL", cfg, err)
	}
}

func TestVoiceSynthesizeSanitizesAndProxiesRawPCM(t *testing.T) {
	var received map[string]string
	piper := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/synthesize" || r.Method != http.MethodPost {
			t.Errorf("upstream = %s %s", r.Method, r.URL.Path)
		}
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &received)
		w.Header().Set("Content-Type", "audio/raw")
		_, _ = w.Write([]byte{1, 2, 3, 4})
	}))
	defer piper.Close()

	cfg := &voiceConfig{Enabled: true, PiperURL: piper.URL}
	rec := httptest.NewRecorder()
	payload, _ := json.Marshal(map[string]string{"text": "### Title\n**bold**\n```go\nsecret\n```"})
	voiceSynthesizeHandler(cfg, piper.Client())(rec, httptest.NewRequest(http.MethodPost, "/api/voice/synthesize", bytes.NewReader(payload)))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("Content-Type"); got != "audio/raw" {
		t.Errorf("Content-Type = %q, want audio/raw", got)
	}
	if !bytes.Equal(rec.Body.Bytes(), []byte{1, 2, 3, 4}) {
		t.Errorf("body = %v, want raw PCM bytes", rec.Body.Bytes())
	}
	want := "Title\nbold\n Code block omitted."
	if received["text"] != want {
		t.Errorf("upstream text = %q, want %q", received["text"], want)
	}
}

func TestVoiceSynthesizeRejectsEmptyAndOversizedText(t *testing.T) {
	cfg := &voiceConfig{Enabled: true, PiperURL: "http://127.0.0.1:1"}
	handler := voiceSynthesizeHandler(cfg, nil)
	for name, text := range map[string]string{"empty": "  ", "oversized": string(bytes.Repeat([]byte("x"), maxVoiceTextBytes+1))} {
		t.Run(name, func(t *testing.T) {
			payload, _ := json.Marshal(map[string]string{"text": text})
			rec := httptest.NewRecorder()
			handler(rec, httptest.NewRequest(http.MethodPost, "/api/voice/synthesize", bytes.NewReader(payload)))
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", rec.Code)
			}
		})
	}
}

func TestVoiceSynthesizeReportsUnreachablePiperAsBadGateway(t *testing.T) {
	cfg := &voiceConfig{Enabled: true, PiperURL: "http://127.0.0.1:1"}
	payload, _ := json.Marshal(map[string]string{"text": "hello"})
	rec := httptest.NewRecorder()
	voiceSynthesizeHandler(cfg, &http.Client{})(rec, httptest.NewRequest(http.MethodPost, "/api/voice/synthesize", bytes.NewReader(payload)))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502", rec.Code)
	}
}
