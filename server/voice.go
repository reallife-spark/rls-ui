package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// The daemon proxies synthesis so browser code never learns a Piper address and
// never has to bypass CORS. The daemon itself stays on its loopback bind; the
// configured Piper URL is an explicit, trusted-network choice.
type voiceConfig struct {
	Enabled bool   `json:"enabled"`
	PiperURL string `json:"piperUrl"`
}

const (
	maxVoiceTextBytes = 4000
	voiceTimeout      = 8 * time.Second
)

func loadVoiceConfig(configPath string) (*voiceConfig, error) {
	data, err := os.ReadFile(configPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var root struct {
		Voice json.RawMessage `json:"voice"`
	}
	if err := json.Unmarshal(data, &root); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	if len(root.Voice) == 0 || string(root.Voice) == "null" {
		return nil, nil
	}
	var cfg voiceConfig
	if err := json.Unmarshal(root.Voice, &cfg); err != nil {
		return nil, fmt.Errorf("parse voice config: %w", err)
	}
	cfg.PiperURL = strings.TrimRight(strings.TrimSpace(cfg.PiperURL), "/")
	if !cfg.Enabled || cfg.PiperURL == "" {
		return nil, nil
	}
	return &cfg, nil
}

func voiceSynthesizeHandler(cfg *voiceConfig, client *http.Client) http.HandlerFunc {
	if client == nil {
		client = &http.Client{Timeout: voiceTimeout}
	}
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Text string `json:"text"`
		}
		decoder := json.NewDecoder(io.LimitReader(r.Body, maxVoiceTextBytes+256))
		if err := decoder.Decode(&request); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid voice payload"})
			return
		}
		text := sanitizeForSpeech(request.Text)
		if text == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "empty voice text"})
			return
		}
		if len([]byte(text)) > maxVoiceTextBytes {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "voice text too long"})
			return
		}
		body, err := json.Marshal(map[string]string{"text": text})
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "encode synthesis request"})
			return
		}
		upstream, err := client.Post(cfg.PiperURL+"/synthesize", "application/json", bytes.NewReader(body))
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "piper unreachable"})
			return
		}
		defer upstream.Body.Close()
		if upstream.StatusCode < 200 || upstream.StatusCode >= 300 {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "piper synthesis failed"})
			return
		}
		raw, err := io.ReadAll(io.LimitReader(upstream.Body, 16<<20))
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "piper response failed"})
			return
		}
		w.Header().Set("Content-Type", "audio/raw")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(raw)
	}
}
