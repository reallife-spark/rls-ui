package main

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func activityFixture(limit int) activityInput {
	return activityInput{
		Actor:   activityActor{Kind: "ai", ID: "assistant", DisplayName: "OpenCode Assistant", Session: "s-1"},
		Channel: "api",
		Target:  activityTarget{Kind: "document", ID: "welcome.docx"},
		Action:  "append",
	}
}

func TestActivityLedgerAppendsJsonlAndReturnsNewestFirst(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "activity.jsonl")
	ledger, err := newActivityLedger(path, 3)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Dir(path))
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("directory mode = %v, %v", info, err)
	}
	for i := 0; i < 5; i++ {
		input := activityFixture(3)
		input.Action = "write-" + string(rune('a'+i))
		ledger.Append(input)
	}
	fileInfo, err := os.Stat(path)
	if err != nil || fileInfo.Mode().Perm() != 0o600 {
		t.Fatalf("file mode = %v, %v", fileInfo, err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	lines := 0
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		var record activityRecord
		if err := json.Unmarshal(scanner.Bytes(), &record); err != nil {
			t.Fatalf("bad line: %v", err)
		}
		lines++
	}
	if lines != 5 {
		t.Fatalf("ledger file has %d lines; want 5", lines)
	}
	recent := ledger.Recent(10)
	if len(recent) != 3 || recent[0].Action != "write-e" || recent[2].Action != "write-c" {
		t.Fatalf("recent = %+v", recent)
	}
	if recent[0].BeforeHash != nil || recent[0].AfterHash != nil {
		t.Error("unavailable hashes must stay null")
	}
}

func TestActivityLedgerPersistsHashesAndActor(t *testing.T) {
	ledger, err := newActivityLedger(filepath.Join(t.TempDir(), "activity.jsonl"), 10)
	if err != nil {
		t.Fatal(err)
	}
	input := activityFixture(10)
	input.BeforeHash = hashPointer("abc")
	input.AfterHash = hashPointer("def")
	ledger.Append(input)
	recent := ledger.Recent(1)
	if recent[0].Actor.Kind != "ai" || recent[0].Actor.Session != "s-1" || recent[0].Channel != "api" {
		t.Fatalf("actor/channel = %+v", recent[0])
	}
	if recent[0].BeforeHash == nil || *recent[0].BeforeHash != "abc" ||
		recent[0].AfterHash == nil || *recent[0].AfterHash != "def" {
		t.Fatalf("hashes = %+v", recent[0])
	}
	if recent[0].ID == "" || !strings.Contains(recent[0].Timestamp, "T") {
		t.Fatalf("record metadata = %+v", recent[0])
	}
}

func TestActivityHandlerBoundsResults(t *testing.T) {
	ledger, err := newActivityLedger(filepath.Join(t.TempDir(), "activity.jsonl"), 2)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 4; i++ {
		ledger.Append(activityFixture(2))
	}
	request := httptest.NewRequest(http.MethodGet, "/api/activity?limit=99", nil)
	response := httptest.NewRecorder()
	activityHandler(ledger)(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d", response.Code)
	}
	var payload struct {
		Activity []activityRecord `json:"activity"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Activity) != 2 {
		t.Fatalf("activity count = %d; want 2", len(payload.Activity))
	}
}
