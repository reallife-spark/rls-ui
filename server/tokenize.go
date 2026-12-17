package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"
	"unicode/utf8"
)

// RLS-UI #28 wraps a real tokenizer backend rather than estimating. The
// daemon only validates and normalizes the request; the helper owns the
// model-specific BPE. A missing helper, tokenizer file or model mapping keeps
// the capability absent, so clients fall back to "unavailable" instead of an
// estimate.
const (
	tokenizeMaxTextBytes = 1 << 20 // 1 MiB
	tokenizeTimeout      = 20 * time.Second
	tokenizeMaxErrorLen  = 300
)

type TokenizeBackend struct {
	Path string `json:"path"`
	ID   string `json:"id"`
}

type TokenizeConfig struct {
	Python     string                     `json:"python,omitempty"`
	Helper     string                     `json:"helper,omitempty"`
	Models     map[string]string          `json:"models,omitempty"`
	Tokenizers map[string]TokenizeBackend `json:"tokenizers,omitempty"`
}

type tokenizeSettings struct {
	Python     string
	Helper     string
	Models     map[string]string
	Tokenizers map[string]TokenizeBackend
}

// loadTokenizeConfig returns nil when the backend is not configured or not
// usable, which leaves the capability and route absent (fail-closed).
func loadTokenizeConfig(path string) (*tokenizeSettings, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var cfg struct {
		Tokenize *TokenizeConfig `json:"tokenize"`
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	if cfg.Tokenize == nil || len(cfg.Tokenize.Models) == 0 || len(cfg.Tokenize.Tokenizers) == 0 {
		return nil, nil
	}
	python := strings.TrimSpace(cfg.Tokenize.Python)
	if python == "" {
		python = "python3"
	}
	helper := strings.TrimSpace(cfg.Tokenize.Helper)
	if helper == "" {
		return nil, nil
	}
	if _, err := exec.LookPath(python); err != nil {
		return nil, nil
	}
	if info, err := os.Stat(helper); err != nil || info.IsDir() {
		return nil, nil
	}
	usable := false
	for _, backend := range cfg.Tokenize.Tokenizers {
		if strings.TrimSpace(backend.Path) == "" {
			continue
		}
		if info, err := os.Stat(backend.Path); err == nil && !info.IsDir() {
			usable = true
			break
		}
	}
	if !usable {
		return nil, nil
	}
	return &tokenizeSettings{
		Python:     python,
		Helper:     helper,
		Models:     cfg.Tokenize.Models,
		Tokenizers: cfg.Tokenize.Tokenizers,
	}, nil
}

// normalizeTokenizeModel resolves provider-qualified ids ("agx64/qwen3-...")
// and exact model tags through the configured mapping. The returned name is the
// configured model key, not the raw request id.
func (s *tokenizeSettings) normalizeTokenizeModel(raw string) (string, TokenizeBackend, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", TokenizeBackend{}, false
	}
	candidates := []string{raw}
	if slash := strings.LastIndex(raw, "/"); slash >= 0 && slash+1 < len(raw) {
		candidates = append(candidates, raw[slash+1:])
	}
	for _, candidate := range candidates {
		key, ok := s.Models[candidate]
		if !ok {
			continue
		}
		if backend, ok := s.Tokenizers[key]; ok && strings.TrimSpace(backend.Path) != "" {
			return candidate, backend, true
		}
	}
	return "", TokenizeBackend{}, false
}

type tokenizeRequest struct {
	Model    string `json:"model"`
	Text     string `json:"text"`
	Provider string `json:"provider,omitempty"`
	Repo     string `json:"repo,omitempty"`
}

type tokenizeResponse struct {
	OK        bool   `json:"ok"`
	Tokens    int    `json:"tokens,omitempty"`
	Tokenizer string `json:"tokenizer,omitempty"`
	Model     string `json:"model,omitempty"`
	Bytes     int    `json:"bytes,omitempty"`
	Chars     int    `json:"chars,omitempty"`
	Error     string `json:"error,omitempty"`
}

type tokenizeHelperResponse struct {
	OK     bool   `json:"ok"`
	Tokens int    `json:"tokens"`
	Error  string `json:"error"`
}

func tokenizeHandler(settings *tokenizeSettings) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, tokenizeResponse{Error: "tokenize requires POST"})
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, tokenizeMaxTextBytes+4096))
		if err != nil {
			writeJSON(w, http.StatusRequestEntityTooLarge, tokenizeResponse{Error: "tokenize request exceeds the 1 MiB text limit"})
			return
		}
		var request tokenizeRequest
		if err := json.Unmarshal(body, &request); err != nil {
			writeJSON(w, http.StatusBadRequest, tokenizeResponse{Error: "invalid tokenize request"})
			return
		}
		text := request.Text
		if len(text) > tokenizeMaxTextBytes {
			writeJSON(w, http.StatusRequestEntityTooLarge, tokenizeResponse{Error: "text exceeds the 1 MiB limit"})
			return
		}
		if text == "" {
			writeJSON(w, http.StatusBadRequest, tokenizeResponse{Error: "text is required"})
			return
		}
		model, backend, ok := settings.normalizeTokenizeModel(request.Model)
		if !ok {
			writeJSON(w, http.StatusBadRequest, tokenizeResponse{Error: "unsupported model: " + request.Model})
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), tokenizeTimeout)
		defer cancel()
		cmd := exec.CommandContext(ctx, settings.Python, settings.Helper, backend.Path, backend.ID)
		cmd.Stdin = strings.NewReader(text)
		var stdout, stderr bytes.Buffer
		cmd.Stdout = &stdout
		cmd.Stderr = &stderr
		if err := cmd.Run(); err != nil {
			detail := strings.TrimSpace(stderr.String())
			if detail == "" {
				detail = err.Error()
			}
			writeJSON(w, http.StatusBadGateway, tokenizeResponse{Error: "tokenizer failed: " + clipTokenizeError(detail)})
			return
		}
		var helper tokenizeHelperResponse
		if err := json.Unmarshal(stdout.Bytes(), &helper); err != nil || !helper.OK {
			detail := helper.Error
			if detail == "" {
				detail = strings.TrimSpace(stdout.String())
			}
			if detail == "" {
				detail = "tokenizer returned an invalid result"
			}
			writeJSON(w, http.StatusBadGateway, tokenizeResponse{Error: "tokenizer failed: " + clipTokenizeError(detail)})
			return
		}
		if helper.Tokens < 0 {
			writeJSON(w, http.StatusBadGateway, tokenizeResponse{Error: "tokenizer returned a negative count"})
			return
		}
		writeJSON(w, http.StatusOK, tokenizeResponse{
			OK:        true,
			Tokens:    helper.Tokens,
			Tokenizer: backend.ID,
			Model:     model,
			Bytes:     len(text),
			Chars:     utf8.RuneCountInString(text),
		})
	}
}

func clipTokenizeError(value string) string {
	value = strings.TrimSpace(value)
	if len(value) > tokenizeMaxErrorLen {
		return value[:tokenizeMaxErrorLen]
	}
	return value
}
