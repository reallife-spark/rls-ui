package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// F09 wraps the existing Python rls-doc bridge rather than reimplementing WOPI
// writes in Go. The CLI remains the single owner of GET_LOCK, OOXML assembly and
// PutFile; this endpoint only validates input, runs it with a strict argv (no
// shell) and maps its lock-refusal exit code to a UI-readable result.
const (
	officeLockMessage = "document is open in Collabora; ask the operator to close it"
	// Keep in sync with LOCK_EXIT_CODE in tools/rls-doc/rls_doc.py.
	officeLockExitCode = 3
	officeMaxTextRunes = 20000
	// Size the body cap for worst-case UTF-8 (4 bytes/rune) plus JSON overhead,
	// so the advertised rune limit is reachable for non-ASCII text.
	officeRequestBytes  = 4*officeMaxTextRunes + 4096
	officeWriteTimeout  = 25 * time.Second
	officeResultMaxChar = 500
)

var officeNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,118}\.docx$`)

// OfficeConfig is the daemon-side office bridge location. The browser never
// chooses this host; it stays in daemon config like the OpenCode upstream.
type OfficeConfig struct {
	WopiBaseURL string `json:"wopiBaseUrl"`
	RlsDoc      string `json:"rlsDoc,omitempty"`
}

type officeSettings struct {
	Upstream *url.URL
	Script   string
	Python   string
}

// loadOfficeConfig returns nil when no office upstream is configured, which
// leaves the capability and routes absent and the browser on its fallback.
func loadOfficeConfig(path string) (*officeSettings, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var cfg struct {
		Office OfficeConfig `json:"office"`
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	upstream, err := parseLoopbackUpstream(cfg.Office.WopiBaseURL, "office")
	if err != nil || upstream == nil {
		return nil, err
	}
	script := strings.TrimSpace(cfg.Office.RlsDoc)
	if script == "" {
		script = filepath.Clean(filepath.Join(filepath.Dir(path), "..", "tools", "rls-doc", "rls_doc.py"))
	}
	python := strings.TrimSpace(os.Getenv("RLS_PYTHON"))
	if python == "" {
		python = "python3"
	}
	return &officeSettings{Upstream: upstream, Script: script, Python: python}, nil
}

func validOfficeName(name string) bool {
	return officeNamePattern.MatchString(name) && !strings.Contains(name, "..")
}

func officePreview(value string, limit int) string {
	runes := []rune(strings.TrimSpace(value))
	if len(runes) > limit {
		runes = runes[:limit]
	}
	return string(runes)
}

var errOfficeLocked = errors.New("office document is locked")

// docWriter is the seam that keeps the HTTP layer testable without Python.
// The token is the per-seat WOPI protocol parameter (never a credential).
type docWriter interface {
	Write(ctx context.Context, action, name, text, token string) (stdout []byte, stderr string, err error)
}

type pythonDocWriter struct {
	settings *officeSettings
}

func (writer pythonDocWriter) Write(ctx context.Context, action, name, text, token string) ([]byte, string, error) {
	args := []string{writer.settings.Script, "--wopi-url", writer.settings.Upstream.String()}
	if token != "" {
		args = append(args, "--token", token)
	}
	args = append(args, action, name, "--text", text)
	command := exec.CommandContext(ctx, writer.settings.Python, args...)
	var stdout, stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr
	err := command.Run()
	detail := officePreview(stderr.String(), officeResultMaxChar)
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) && exitErr.ExitCode() == officeLockExitCode {
		return nil, detail, errOfficeLocked
	}
	if err != nil {
		return nil, detail, err
	}
	return stdout.Bytes(), "", nil
}

type officeWriteRequest struct {
	Name    string         `json:"name"`
	Text    string         `json:"text"`
	Actor   *activityActor `json:"actor"`
	Channel string         `json:"channel"`
}

type officeWriteResult struct {
	OK         bool    `json:"ok"`
	Locked     bool    `json:"locked,omitempty"`
	Error      string  `json:"error,omitempty"`
	Status     string  `json:"status,omitempty"`
	Name       string  `json:"name,omitempty"`
	EditorURL  string  `json:"editorUrl,omitempty"`
	BeforeHash *string `json:"beforeHash,omitempty"`
	AfterHash  *string `json:"afterHash,omitempty"`
}

const (
	officeActorMax     = 120
	officeSessionMax   = 120
	defaultOfficeActor = "assistant"
)

// requestActor validates the caller-supplied identity. Absent identity falls
// back to the AI operator so existing API callers remain attributable.
func requestActor(actor *activityActor, channel string) (activityActor, string) {
	result := activityActor{Kind: "ai", ID: defaultOfficeActor, DisplayName: "OpenCode Assistant"}
	if actor != nil {
		if actor.Kind == "human" || actor.Kind == "ai" {
			result.Kind = actor.Kind
		}
		if seatIDPattern.MatchString(actor.ID) {
			result.ID = actor.ID
		}
		if name := strings.TrimSpace(actor.DisplayName); name != "" && len([]rune(name)) <= officeActorMax {
			result.DisplayName = name
		}
		if session := strings.TrimSpace(actor.Session); session != "" && len(session) <= officeSessionMax {
			result.Session = session
		}
	}
	switch channel {
	case "api", "visual", "wopi":
		return result, channel
	default:
		return result, "api"
	}
}

// officeHandler exposes one write action. There is deliberately no force path:
// a held WOPI lock always returns locked=true and no write reaches PutFile.
// A successful write appends one attribution ledger record when a ledger is set.
func officeHandler(writer docWriter, action string, ledger *activityLedger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, officeWriteResult{Error: "office writes require POST"})
			return
		}
		var request officeWriteRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, officeRequestBytes)).Decode(&request); err != nil {
			writeJSON(w, http.StatusBadRequest, officeWriteResult{Error: "invalid office write request"})
			return
		}
		name := strings.TrimSpace(request.Name)
		if action == "append" {
			name = strings.TrimSpace(r.PathValue("name"))
		}
		if !validOfficeName(name) {
			writeJSON(w, http.StatusBadRequest, officeWriteResult{Error: "document name must be a plain .docx filename"})
			return
		}
		text := strings.TrimSpace(request.Text)
		if text == "" || len([]rune(text)) > officeMaxTextRunes {
			writeJSON(w, http.StatusBadRequest, officeWriteResult{Error: "write text must be 1-20000 characters"})
			return
		}

		actor, channel := requestActor(request.Actor, request.Channel)
		ctx, cancel := context.WithTimeout(r.Context(), officeWriteTimeout)
		defer cancel()
		stdout, detail, err := writer.Write(ctx, action, name, text, wopiToken(actor.ID, name, actor.DisplayName))
		if errors.Is(err, errOfficeLocked) {
			writeJSON(w, http.StatusConflict, officeWriteResult{Locked: true, Error: officeLockMessage})
			return
		}
		if err != nil {
			message := detail
			if message == "" {
				message = err.Error()
			}
			writeJSON(w, http.StatusBadGateway, officeWriteResult{Error: "office bridge failed: " + officePreview(message, officeResultMaxChar)})
			return
		}
		var result officeWriteResult
		if err := json.Unmarshal(stdout, &result); err != nil || result.Name == "" {
			writeJSON(w, http.StatusBadGateway, officeWriteResult{Error: "office bridge returned an invalid write result"})
			return
		}
		result.OK = true
		if ledger != nil {
			ledger.Append(activityInput{
				Actor:      actor,
				Channel:    channel,
				Target:     activityTarget{Kind: "document", ID: name},
				Action:     action,
				BeforeHash: result.BeforeHash,
				AfterHash:  result.AfterHash,
			})
		}
		writeJSON(w, http.StatusOK, result)
	}
}
