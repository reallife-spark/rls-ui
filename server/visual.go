package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// The visual seat is a daemon-managed headless Chromium pointed at the same
// standalone Collabora instance the humans use. It gives the AI eyes (CDP
// screenshots) and hands (CDP input) without placing Collabora inside a
// Desktop sandbox. All addresses come from config or the attach request, which
// is restricted to loopback — the browser never chooses an arbitrary host.

type visualSeatConfig struct {
	Enabled     bool   `json:"enabled"`
	Chrome      string `json:"chrome"`
	Port        int    `json:"port"`
	UserDataDir string `json:"userDataDir"`
}

type visualSeatSettings struct {
	Config *visualSeatConfig
}

func loadVisualSeatConfig(path string) (*visualSeatSettings, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read visual config: %w", err)
	}
	var cfg struct {
		Visual visualSeatConfig `json:"visual"`
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse visual config: %w", err)
	}
	if !cfg.Visual.Enabled {
		return nil, nil
	}
	if strings.TrimSpace(cfg.Visual.Chrome) == "" {
		cfg.Visual.Chrome = "chromium"
	}
	if cfg.Visual.Port < 1 || cfg.Visual.Port > 65535 {
		cfg.Visual.Port = 9335
	}
	if strings.TrimSpace(cfg.Visual.UserDataDir) == "" {
		cfg.Visual.UserDataDir = filepath.Join(os.TempDir(), "rls-visual-seat")
	}
	return &visualSeatSettings{Config: &cfg.Visual}, nil
}

type visualSeatState struct {
	Available bool   `json:"available"`
	Attached  bool   `json:"attached"`
	URL       string `json:"url"`
}

type visualInput struct {
	Type   string `json:"type"`
	X      int    `json:"x"`
	Y      int    `json:"y"`
	Button string `json:"button"`
	Key    string `json:"key"`
	Text   string `json:"text"`
}

type visualSeat interface {
	State() visualSeatState
	Attach(ctx context.Context, editorURL string) error
	Frame(ctx context.Context) ([]byte, error)
	Input(ctx context.Context, event visualInput) error
	Detach(ctx context.Context) error
}

func isLoopbackEditorURL(raw string) bool {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return false
	}
	host := parsed.Hostname()
	return host == "127.0.0.1" || host == "localhost" || host == "::1"
}

// visualSeatHandler exposes the seat over the daemon's private-bind surface.
// It dispatches by method and path so main.go registers one route per action.
func visualSeatHandler(seat visualSeat) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		switch {
		case path == "/api/visual/seat" && r.Method == http.MethodGet:
			writeJSON(w, http.StatusOK, seat.State())
		case path == "/api/visual/seat/attach" && r.Method == http.MethodPost:
			var request struct {
				URL string `json:"url"`
			}
			if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&request); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid attach request"})
				return
			}
			if !isLoopbackEditorURL(request.URL) {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "editor url must be loopback"})
				return
			}
			if err := seat.Attach(r.Context(), request.URL); err != nil {
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "attach failed"})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		case path == "/api/visual/seat/frame" && r.Method == http.MethodGet:
			frame, err := seat.Frame(r.Context())
			if err != nil {
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "frame unavailable"})
				return
			}
			w.Header().Set("Content-Type", "image/png")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(frame)
		case path == "/api/visual/seat/input" && r.Method == http.MethodPost:
			var event visualInput
			if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&event); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid input"})
				return
			}
			if err := seat.Input(r.Context(), event); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		case path == "/api/visual/seat/detach" && r.Method == http.MethodPost:
			if err := seat.Detach(r.Context()); err != nil {
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "detach failed"})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		default:
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "visual seat action not found"})
		}
	}
}

// cdpClient is the minimal Chrome DevTools Protocol request/response seam.
// Responses are matched by id so screenshot and input commands never cross.
type cdpReply struct {
	ID     int             `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
}

type cdpClient struct {
	conn    *websocket.Conn
	mu      sync.Mutex
	writeMu sync.Mutex
	seq     int
	pending map[int]chan cdpReply
	closed  chan struct{}
	once    sync.Once
}

func newCDPClient(conn *websocket.Conn) *cdpClient {
	client := &cdpClient{
		conn:    conn,
		pending: map[int]chan cdpReply{},
		closed:  make(chan struct{}),
	}
	go client.readLoop()
	return client
}

func (client *cdpClient) readLoop() {
	for {
		_, data, err := client.conn.Read(context.Background())
		if err != nil {
			client.once.Do(func() { close(client.closed) })
			return
		}
		var reply cdpReply
		if json.Unmarshal(data, &reply) != nil {
			continue
		}
		client.mu.Lock()
		channel := client.pending[reply.ID]
		delete(client.pending, reply.ID)
		client.mu.Unlock()
		if channel != nil {
			channel <- reply
		}
	}
}

func (client *cdpClient) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	client.mu.Lock()
	client.seq++
	id := client.seq
	channel := make(chan cdpReply, 1)
	client.pending[id] = channel
	client.mu.Unlock()

	command := map[string]any{"id": id, "method": method}
	if params != nil {
		command["params"] = params
	}
	body, err := json.Marshal(command)
	if err != nil {
		return nil, err
	}
	client.writeMu.Lock()
	writeErr := client.conn.Write(ctx, websocket.MessageText, body)
	client.writeMu.Unlock()
	if writeErr != nil {
		return nil, writeErr
	}
	select {
	case reply := <-channel:
		if reply.Error != nil {
			return nil, fmt.Errorf("cdp %s: %s", method, reply.Error.Message)
		}
		return reply.Result, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-client.closed:
		return nil, fmt.Errorf("cdp connection closed")
	}
}

type cdpSeat struct {
	settings *visualSeatSettings
	mu       sync.Mutex
	process  *exec.Cmd
	client   *cdpClient
	state    visualSeatState
}

func newCDPSeat(settings *visualSeatSettings) *cdpSeat {
	return &cdpSeat{settings: settings, state: visualSeatState{Available: true}}
}

func (seat *cdpSeat) State() visualSeatState {
	seat.mu.Lock()
	defer seat.mu.Unlock()
	state := seat.state
	state.Available = true
	return state
}

// launch starts Chromium with strict argv and connects to its page target.
// The process is intentionally not bound to a request context: it lives until
// an explicit detach, matching the "no reaping while attached" rule.
func (seat *cdpSeat) launch(ctx context.Context) error {
	cfg := seat.settings.Config
	args := []string{
		"--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
		"--remote-debugging-port=" + strconv.Itoa(cfg.Port),
		"--user-data-dir=" + cfg.UserDataDir,
		"about:blank",
	}
	process := exec.Command(cfg.Chrome, args...)
	if err := process.Start(); err != nil {
		return fmt.Errorf("start visual seat: %w", err)
	}
	wsURL, err := waitForCDPTarget(ctx, cfg.Port)
	if err != nil {
		_ = process.Process.Kill()
		return err
	}
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		_ = process.Process.Kill()
		return fmt.Errorf("dial visual seat: %w", err)
	}
	client := newCDPClient(conn)
	if _, err := client.call(ctx, "Page.enable", nil); err != nil {
		_ = conn.Close(websocket.StatusInternalError, "page enable failed")
		_ = process.Process.Kill()
		return err
	}
	seat.process = process
	seat.client = client
	return nil
}

func waitForCDPTarget(ctx context.Context, port int) (string, error) {
	client := &http.Client{Timeout: 500 * time.Millisecond}
	target := fmt.Sprintf("http://127.0.0.1:%d/json/list", port)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		response, err := client.Get(target)
		if err == nil {
			body, readErr := io.ReadAll(io.LimitReader(response.Body, 1<<20))
			response.Body.Close()
			if readErr == nil {
				var pages []struct {
					Type                 string `json:"type"`
					WebSocketDebuggerURL string `json:"webSocketDebuggerUrl"`
				}
				if json.Unmarshal(body, &pages) == nil {
					for _, page := range pages {
						if page.Type == "page" && page.WebSocketDebuggerURL != "" {
							return page.WebSocketDebuggerURL, nil
						}
					}
				}
			}
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	return "", fmt.Errorf("visual seat did not start on port %d", port)
}

func (seat *cdpSeat) Attach(ctx context.Context, editorURL string) error {
	seat.mu.Lock()
	if seat.client == nil {
		if err := seat.launch(ctx); err != nil {
			seat.mu.Unlock()
			return err
		}
	}
	client := seat.client
	seat.mu.Unlock()
	if _, err := client.call(ctx, "Page.navigate", map[string]any{"url": editorURL}); err != nil {
		return err
	}
	seat.mu.Lock()
	seat.state.Attached = true
	seat.state.URL = editorURL
	seat.mu.Unlock()
	return nil
}

func (seat *cdpSeat) Frame(ctx context.Context) ([]byte, error) {
	seat.mu.Lock()
	client := seat.client
	seat.mu.Unlock()
	if client == nil {
		return nil, fmt.Errorf("visual seat is not attached")
	}
	reply, err := client.call(ctx, "Page.captureScreenshot", map[string]any{"format": "png"})
	if err != nil {
		return nil, err
	}
	var result struct {
		Data string `json:"data"`
	}
	if err := json.Unmarshal(reply, &result); err != nil {
		return nil, err
	}
	return base64.StdEncoding.DecodeString(result.Data)
}

func (seat *cdpSeat) Input(ctx context.Context, event visualInput) error {
	seat.mu.Lock()
	client := seat.client
	seat.mu.Unlock()
	if client == nil {
		return fmt.Errorf("visual seat is not attached")
	}
	switch event.Type {
	case "mousePressed", "mouseReleased", "mouseMoved", "mouseWheel":
		button := event.Button
		if button == "" {
			button = "left"
		}
		_, err := client.call(ctx, "Input.dispatchMouseEvent", map[string]any{
			"type": event.Type, "x": event.X, "y": event.Y,
			"button": button, "clickCount": 1,
		})
		return err
	case "keyDown", "keyUp", "rawKeyDown":
		_, err := client.call(ctx, "Input.dispatchKeyEvent", map[string]any{
			"type": event.Type, "key": event.Key, "text": event.Key,
		})
		return err
	case "insertText":
		_, err := client.call(ctx, "Input.insertText", map[string]any{"text": event.Text})
		return err
	default:
		return fmt.Errorf("unsupported visual input type %q", event.Type)
	}
}

func (seat *cdpSeat) Detach(ctx context.Context) error {
	seat.mu.Lock()
	client := seat.client
	process := seat.process
	seat.client = nil
	seat.process = nil
	seat.state.Attached = false
	seat.state.URL = ""
	seat.mu.Unlock()
	if client != nil {
		_ = client.conn.Close(websocket.StatusNormalClosure, "detached")
	}
	if process != nil && process.Process != nil {
		_ = process.Process.Kill()
	}
	_ = ctx
	return nil
}
