package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"strings"
)

// F10 turns the single WOPI identity into per-seat identities. The token is a
// protocol parameter, not a credential: the private bind remains the boundary.
// Shape: rls.<alphanumeric-seat-id>.<sha256(document)[:8]>.<base64url(name)>.
var (
	seatIDPattern = regexp.MustCompile(`^[A-Za-z0-9]{1,64}$`)
	seatsPattern  = regexp.MustCompile(`[^A-Za-z0-9]`)
)

type humanSeatConfig struct {
	SeatID      string `json:"seatId"`
	DisplayName string `json:"displayName"`
}

type aiSeatConfig struct {
	SeatID string `json:"seatId"`
	Label  string `json:"label"`
}

type activityConfig struct {
	Path  string `json:"path"`
	Limit int    `json:"limit"`
}

type collaborationConfig struct {
	Enabled  bool            `json:"enabled"`
	Human    humanSeatConfig `json:"human"`
	AI       aiSeatConfig    `json:"ai"`
	Activity activityConfig  `json:"activity"`
}

type activityActor struct {
	Kind        string `json:"kind"`
	ID          string `json:"id"`
	DisplayName string `json:"displayName"`
	Session     string `json:"session,omitempty"`
}

type collaborationSeat struct {
	activityActor
	Target string `json:"target"`
	Token  string `json:"token"`
}

// loadCollaborationConfig reads the collaboration block from the daemon config
// file, falling back to a sibling config/collaboration.json. Disabled or absent
// config leaves the capability off and every browser seam offline.
func loadCollaborationConfig(configPath string) (*collaborationConfig, error) {
	data, err := os.ReadFile(configPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var root struct {
		Collaboration json.RawMessage `json:"collaboration"`
	}
	if err := json.Unmarshal(data, &root); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	var cfg collaborationConfig
	if len(root.Collaboration) > 0 && string(root.Collaboration) != "null" {
		if err := json.Unmarshal(root.Collaboration, &cfg); err != nil {
			return nil, fmt.Errorf("parse collaboration config: %w", err)
		}
	} else {
		sibling := filepath.Join(filepath.Dir(configPath), "collaboration.json")
		body, err := os.ReadFile(sibling)
		if err != nil {
			if os.IsNotExist(err) {
				return nil, nil
			}
			return nil, fmt.Errorf("read collaboration config: %w", err)
		}
		if err := json.Unmarshal(body, &cfg); err != nil {
			return nil, fmt.Errorf("parse collaboration config: %w", err)
		}
	}
	if !cfg.Enabled {
		return nil, nil
	}

	cfg.Human.SeatID = sanitizeSeatID(cfg.Human.SeatID, "human")
	if strings.TrimSpace(cfg.Human.DisplayName) == "" {
		cfg.Human.DisplayName = localDisplayName()
	}
	cfg.AI.SeatID = sanitizeSeatID(cfg.AI.SeatID, "assistant")
	if strings.TrimSpace(cfg.AI.Label) == "" {
		cfg.AI.Label = "OpenCode Assistant"
	}
	if strings.TrimSpace(cfg.Activity.Path) == "" {
		cfg.Activity.Path = filepath.Join(filepath.Dir(configPath), "..", "runtime", "activity.jsonl")
	}
	if cfg.Activity.Limit <= 0 || cfg.Activity.Limit > 1000 {
		cfg.Activity.Limit = 200
	}
	return &cfg, nil
}

func sanitizeSeatID(raw, fallback string) string {
	id := seatsPattern.ReplaceAllString(strings.TrimSpace(raw), "")
	if id == "" {
		return fallback
	}
	if len(id) > 64 {
		id = id[:64]
	}
	return id
}

func localDisplayName() string {
	current, err := user.Current()
	if err == nil && strings.TrimSpace(current.Name) != "" {
		return strings.TrimSpace(current.Name)
	}
	if err == nil && strings.TrimSpace(current.Username) != "" {
		return strings.TrimSpace(current.Username)
	}
	return "rls-operator"
}

// wopiToken scopes a non-secret protocol token to one seat and one document.
func wopiToken(seatID, document, displayName string) string {
	sum := sha256.Sum256([]byte(document))
	docHash := hex.EncodeToString(sum[:])[:8]
	name := base64.RawURLEncoding.EncodeToString([]byte(displayName))
	return fmt.Sprintf("rls.%s.%s.%s", seatID, docHash, name)
}

func collaborationSeatsHandler(cfg *collaborationConfig) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "seats require GET"})
			return
		}
		document := strings.TrimSpace(r.URL.Query().Get("document"))
		if !validOfficeName(document) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "document must be a plain .docx filename"})
			return
		}
		session := strings.TrimSpace(r.URL.Query().Get("session"))
		human := activityActor{Kind: "human", ID: cfg.Human.SeatID, DisplayName: cfg.Human.DisplayName}
		ai := activityActor{Kind: "ai", ID: cfg.AI.SeatID, DisplayName: cfg.AI.Label, Session: session}
		writeJSON(w, http.StatusOK, map[string]any{
			"document": document,
			"seats": []collaborationSeat{
				{activityActor: human, Target: document, Token: wopiToken(human.ID, document, human.DisplayName)},
				{activityActor: ai, Target: document, Token: wopiToken(ai.ID, document, ai.DisplayName)},
			},
		})
	}
}
