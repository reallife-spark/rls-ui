package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestLoadVisualSeatConfigIsOptionalAndDisabledByDefault(t *testing.T) {
	dir := t.TempDir()
	missing := filepath.Join(dir, "daemon.json")
	got, err := loadVisualSeatConfig(missing)
	if err != nil || got != nil {
		t.Fatalf("missing = %v, %v; want nil, nil", got, err)
	}
	path := filepath.Join(dir, "daemon.json")
	if err := os.WriteFile(path, []byte(`{"visual":{"enabled":false}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if disabled, err := loadVisualSeatConfig(path); err != nil || disabled != nil {
		t.Fatalf("disabled = %v, %v", disabled, err)
	}
	if err := os.WriteFile(path, []byte(`{"visual":{"enabled":true}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadVisualSeatConfig(path)
	if err != nil || cfg == nil || cfg.Config.Chrome != "chromium" || cfg.Config.Port != 9335 {
		t.Fatalf("enabled = %+v, %v", cfg, err)
	}
}

type stubVisualSeat struct {
	state     visualSeatState
	attachURL string
	frames    int
	inputs    []visualInput
}

func (seat *stubVisualSeat) State() visualSeatState { return seat.state }
func (seat *stubVisualSeat) Attach(_ context.Context, url string) error {
	seat.attachURL = url
	seat.state.Attached = true
	seat.state.URL = url
	return nil
}
func (seat *stubVisualSeat) Frame(_ context.Context) ([]byte, error) {
	seat.frames++
	return []byte("png-bytes"), nil
}
func (seat *stubVisualSeat) Input(_ context.Context, event visualInput) error {
	seat.inputs = append(seat.inputs, event)
	return nil
}
func (seat *stubVisualSeat) Detach(_ context.Context) error {
	seat.state.Attached = false
	seat.state.URL = ""
	return nil
}

func TestVisualSeatHandlersExposeStateFrameAndInput(t *testing.T) {
	seat := &stubVisualSeat{state: visualSeatState{Available: true}}
	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		visualSeatHandler(seat)(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	post := func(path, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		visualSeatHandler(seat)(rec, httptest.NewRequest(http.MethodPost, path, strings.NewReader(body)))
		return rec
	}

	rec := get("/api/visual/seat")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"available":true`) {
		t.Fatalf("state = %d %s", rec.Code, rec.Body.String())
	}

	rec = post("/api/visual/seat/attach", `{"url":"http://127.0.0.1:8080/office/doc.docx"}`)
	if rec.Code != http.StatusOK || seat.attachURL == "" {
		t.Fatalf("attach = %d %s, url = %q", rec.Code, rec.Body.String(), seat.attachURL)
	}
	// A non-loopback editor URL must be rejected — the browser never chooses a host.
	rec = post("/api/visual/seat/attach", `{"url":"https://example.com/doc.docx"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("external attach = %d; want 400", rec.Code)
	}

	rec = get("/api/visual/seat/frame")
	if rec.Code != http.StatusOK || rec.Body.String() != "png-bytes" ||
		rec.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("frame = %d %s type=%s", rec.Code, rec.Body.String(), rec.Header().Get("Content-Type"))
	}

	rec = post("/api/visual/seat/input", `{"type":"mouse","x":12,"y":34,"button":"left"}`)
	if rec.Code != http.StatusOK || len(seat.inputs) != 1 || seat.inputs[0].Type != "mouse" || seat.inputs[0].X != 12 {
		t.Fatalf("input = %d %s, events = %+v", rec.Code, rec.Body.String(), seat.inputs)
	}

	rec = post("/api/visual/seat/detach", `{}`)
	if rec.Code != http.StatusOK || seat.state.Attached {
		t.Fatalf("detach = %d %s, state = %+v", rec.Code, rec.Body.String(), seat.state)
	}
}

func TestCDPClientMatchesResponsesByID(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close(websocket.StatusNormalClosure, "bye")
		for {
			_, data, err := conn.Read(r.Context())
			if err != nil {
				return
			}
			var command struct {
				ID     int    `json:"id"`
				Method string `json:"method"`
			}
			if err := json.Unmarshal(data, &command); err != nil {
				return
			}
			result := map[string]any{"ok": true}
			if command.Method == "Page.captureScreenshot" {
				result["data"] = base64.StdEncoding.EncodeToString([]byte("PNG"))
			}
			reply, _ := json.Marshal(map[string]any{"id": command.ID, "result": result})
			_ = conn.Write(r.Context(), websocket.MessageText, reply)
		}
	}))
	defer server.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	client := newCDPClient(conn)
	reply, err := client.call(ctx, "Page.captureScreenshot", map[string]any{"format": "png"})
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Data string `json:"data"`
	}
	if err := json.Unmarshal(reply, &decoded); err != nil {
		t.Fatal(err)
	}
	raw, err := base64.StdEncoding.DecodeString(decoded.Data)
	if err != nil || string(raw) != "PNG" {
		t.Fatalf("frame = %q, %v", raw, err)
	}
}
