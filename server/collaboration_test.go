package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWopiTokenIsSeatAndDocumentScoped(t *testing.T) {
	token := wopiToken("human", "welcome.docx", "Ada Lovelace")
	parts := strings.Split(token, ".")
	if len(parts) != 4 || parts[0] != "rls" || parts[1] != "human" || len(parts[2]) != 8 {
		t.Fatalf("unexpected token shape: %q", token)
	}
	name, err := base64.RawURLEncoding.DecodeString(parts[3])
	if err != nil || string(name) != "Ada Lovelace" {
		t.Fatalf("display name = %q, %v", name, err)
	}
	if token == wopiToken("assistant", "welcome.docx", "Ada Lovelace") ||
		token == wopiToken("human", "other.docx", "Ada Lovelace") {
		t.Error("token did not change with seat or document")
	}
}

func TestLoadCollaborationConfigIsOptionalAndSanitizes(t *testing.T) {
	dir := t.TempDir()
	missing := filepath.Join(dir, "daemon.json")
	got, err := loadCollaborationConfig(missing)
	if err != nil || got != nil {
		t.Fatalf("missing config = %v, %v; want nil, nil", got, err)
	}

	path := filepath.Join(dir, "daemon.json")
	body := `{"collaboration":{"enabled":true,"human":{"seatId":"raxxar-user","displayName":"Ada"},` +
		`"ai":{"label":"OpenCode Assistant"},"activity":{"path":"/tmp/rls-activity.jsonl","limit":5}}}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadCollaborationConfig(path)
	if err != nil || cfg == nil {
		t.Fatalf("load = %v, %v", cfg, err)
	}
	if cfg.Human.SeatID != "raxxaruser" || cfg.Human.DisplayName != "Ada" {
		t.Errorf("human seat = %+v", cfg.Human)
	}
	if cfg.AI.SeatID != "assistant" || cfg.AI.Label != "OpenCode Assistant" {
		t.Errorf("ai seat = %+v", cfg.AI)
	}
	if cfg.Activity.Limit != 5 || cfg.Activity.Path != "/tmp/rls-activity.jsonl" {
		t.Errorf("activity = %+v", cfg.Activity)
	}

	if err := os.WriteFile(path, []byte(`{"collaboration":{"enabled":false}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if disabled, err := loadCollaborationConfig(path); err != nil || disabled != nil {
		t.Fatalf("disabled config = %v, %v; want nil, nil", disabled, err)
	}
}

func TestLoadCollaborationConfigFallsBackToSiblingFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "daemon.json")
	if err := os.WriteFile(path, []byte(`{"baseUrl":""}`), 0o600); err != nil {
		t.Fatal(err)
	}
	sibling := filepath.Join(dir, "collaboration.json")
	body := `{"enabled":true,"human":{"displayName":"Grace"},"activity":{"path":"/tmp/rls-sibling.jsonl"}}`
	if err := os.WriteFile(sibling, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadCollaborationConfig(path)
	if err != nil || cfg == nil || cfg.Human.DisplayName != "Grace" {
		t.Fatalf("sibling config = %+v, %v", cfg, err)
	}
}

func TestCollaborationSeatsHandlerReturnsDistinctIdentities(t *testing.T) {
	cfg := &collaborationConfig{
		Human: humanSeatConfig{SeatID: "human", DisplayName: "Ada"},
		AI:    aiSeatConfig{SeatID: "assistant", Label: "OpenCode Assistant"},
	}
	request := httptest.NewRequest(http.MethodGet, "/api/collaboration/seats?document=welcome.docx&session=s-1", nil)
	response := httptest.NewRecorder()
	collaborationSeatsHandler(cfg)(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d", response.Code)
	}
	var payload struct {
		Document string              `json:"document"`
		Seats    []collaborationSeat `json:"seats"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Document != "welcome.docx" || len(payload.Seats) != 2 {
		t.Fatalf("payload = %+v", payload)
	}
	if payload.Seats[0].Kind != "human" || payload.Seats[0].DisplayName != "Ada" {
		t.Errorf("human seat = %+v", payload.Seats[0])
	}
	if payload.Seats[1].Kind != "ai" || payload.Seats[1].Session != "s-1" {
		t.Errorf("ai seat = %+v", payload.Seats[1])
	}
	if payload.Seats[0].Token == payload.Seats[1].Token {
		t.Error("human and AI seats share a token")
	}
}

func TestCollaborationSeatsHandlerRejectsBadDocument(t *testing.T) {
	cfg := &collaborationConfig{Human: humanSeatConfig{SeatID: "human"}, AI: aiSeatConfig{SeatID: "assistant"}}
	request := httptest.NewRequest(http.MethodGet, "/api/collaboration/seats?document=../evil.docx", nil)
	response := httptest.NewRecorder()
	collaborationSeatsHandler(cfg)(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d; want 400", response.Code)
	}
}
