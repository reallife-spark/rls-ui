package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// activityTarget names the thing an action changed. Hashes are pointers so a
// missing side is serialized as an explicit null, as the F10 contract requires.
type activityTarget struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

type activityRecord struct {
	ID         string         `json:"id"`
	Timestamp  string         `json:"timestamp"`
	Actor      activityActor  `json:"actor"`
	Channel    string         `json:"channel"`
	Target     activityTarget `json:"target"`
	Action     string         `json:"action"`
	BeforeHash *string        `json:"beforeHash"`
	AfterHash  *string        `json:"afterHash"`
}

// activityLedger is an append-only JSONL file plus a bounded in-memory view.
// The file is daemon-local (0600 in a 0700 directory), never browser storage.
type activityLedger struct {
	mu      sync.Mutex
	path    string
	limit   int
	counter uint64
	records []activityRecord
}

func newActivityLedger(path string, limit int) (*activityLedger, error) {
	if strings.TrimSpace(path) == "" {
		return nil, fmt.Errorf("activity log path is required")
	}
	if limit <= 0 || limit > 1000 {
		limit = 200
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create activity directory: %w", err)
	}
	if err := os.Chmod(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("secure activity directory: %w", err)
	}
	return &activityLedger{path: path, limit: limit, records: make([]activityRecord, 0, limit)}, nil
}

func hashPointer(value string) *string {
	if value == "" {
		return nil
	}
	copy := value
	return &copy
}

// Record is a write built by the caller; the ledger owns id and timestamp.
type activityInput struct {
	Actor      activityActor
	Channel    string
	Target     activityTarget
	Action     string
	BeforeHash *string
	AfterHash  *string
}

func (ledger *activityLedger) Append(input activityInput) activityRecord {
	ledger.mu.Lock()
	defer ledger.mu.Unlock()

	ledger.counter++
	now := time.Now().UTC()
	record := activityRecord{
		ID:         fmt.Sprintf("%d-%06d", now.UnixNano(), ledger.counter),
		Timestamp:  now.Format(time.RFC3339Nano),
		Actor:      input.Actor,
		Channel:    input.Channel,
		Target:     input.Target,
		Action:     input.Action,
		BeforeHash: input.BeforeHash,
		AfterHash:  input.AfterHash,
	}
	line, err := json.Marshal(record)
	if err != nil {
		return record
	}
	file, err := os.OpenFile(ledger.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err == nil {
		_, err = file.Write(append(line, '\n'))
		_ = file.Close()
	}
	if err == nil {
		_ = os.Chmod(ledger.path, 0o600)
	}
	ledger.records = append(ledger.records, record)
	if len(ledger.records) > ledger.limit {
		ledger.records = append([]activityRecord(nil), ledger.records[len(ledger.records)-ledger.limit:]...)
	}
	return record
}

// Recent returns newest-first records, bounded by the requested limit.
func (ledger *activityLedger) Recent(limit int) []activityRecord {
	ledger.mu.Lock()
	defer ledger.mu.Unlock()
	if limit <= 0 || limit > len(ledger.records) {
		limit = len(ledger.records)
	}
	result := make([]activityRecord, 0, limit)
	for i := len(ledger.records) - 1; i >= len(ledger.records)-limit; i-- {
		result = append(result, ledger.records[i])
	}
	return result
}

func activityHandler(ledger *activityLedger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "activity requires GET"})
			return
		}
		limit := ledger.limit
		if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
			if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 && parsed <= ledger.limit {
				limit = parsed
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"activity": ledger.Recent(limit)})
	}
}
