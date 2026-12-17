package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// F10 desktop sandboxes are local Docker containers on the private-bind host.
// The daemon owns container lifecycle and a loopback RFB websocket proxy; the
// browser never sees a VNC password or a public address. The full VM remains
// optional and is not started by this seam.
var (
	desktopIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	desktopActionMax = 16 << 10
)

type desktopConfig struct {
	Enabled        bool     `json:"enabled"`
	Runtime        string   `json:"runtime"`
	Image          string   `json:"image"`
	SeatPool       []string `json:"seatPool"`
	VncPortRange   []int    `json:"vncPortRange"`
	SharedRepoRoot string   `json:"sharedRepoRoot"`
	// PublishHost is the interface the container's VNC port is published on and
	// DialHost the address the daemon dials. Both default to loopback; a remote
	// Docker host (vmfarm) sets both to its WireGuard address.
	PublishHost string `json:"publishHost"`
	DialHost    string `json:"dialHost"`
	SnapshotDir string `json:"snapshotDir"`
	// libvirt runtime: the VM lives on vmfarm and its VNC stream is exposed on
	// the daemon host through a loopback SSH tunnel.
	VMName         string `json:"vmName"`
	LibvirtHost    string `json:"libvirtHost"`
	LibvirtUser    string `json:"libvirtUser"`
	VncPort        int    `json:"vncPort"`
	GoldenSnapshot string `json:"goldenSnapshot"`
	UI             struct {
		Placeholder    string `json:"placeholder"`
		ModeLabel      string `json:"modeLabel"`
		NoVncAssetPath string `json:"noVncAssetPath"`
	} `json:"ui"`
}

type desktopSettings struct {
	Config *desktopConfig
	Python string
	Docker string
}

// loadDesktopConfig reads the daemon config and the sibling config/desktop.json.
// Disabled or absent config leaves the capability off and every route absent.
func loadDesktopConfig(configPath string) (*desktopSettings, error) {
	data, err := os.ReadFile(configPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var daemon struct {
		Desktop json.RawMessage `json:"desktop"`
	}
	if err := json.Unmarshal(data, &daemon); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	var cfg desktopConfig
	if len(daemon.Desktop) > 0 && string(daemon.Desktop) != "null" {
		if err := json.Unmarshal(daemon.Desktop, &cfg); err != nil {
			return nil, fmt.Errorf("parse desktop config: %w", err)
		}
	} else {
		sibling := filepath.Join(filepath.Dir(configPath), "desktop.json")
		body, err := os.ReadFile(sibling)
		if err != nil {
			if os.IsNotExist(err) {
				return nil, nil
			}
			return nil, fmt.Errorf("read desktop config: %w", err)
		}
		if err := json.Unmarshal(body, &cfg); err != nil {
			return nil, fmt.Errorf("parse desktop config: %w", err)
		}
	}
	if !cfg.Enabled {
		return nil, nil
	}
	if strings.TrimSpace(cfg.Runtime) == "" {
		cfg.Runtime = "docker"
	}
	if len(cfg.SeatPool) == 0 {
		cfg.SeatPool = []string{"desk-1"}
	}
	if len(cfg.VncPortRange) != 2 || cfg.VncPortRange[0] < 1 || cfg.VncPortRange[1] < cfg.VncPortRange[0] {
		cfg.VncPortRange = []int{5900, 5999}
	}
	cfg.PublishHost = strings.TrimSpace(cfg.PublishHost)
	if cfg.PublishHost == "" {
		cfg.PublishHost = "127.0.0.1"
	}
	cfg.DialHost = strings.TrimSpace(cfg.DialHost)
	if cfg.DialHost == "" {
		cfg.DialHost = cfg.PublishHost
	}
	switch cfg.Runtime {
	case "libvirt":
		cfg.VMName = strings.TrimSpace(cfg.VMName)
		if !desktopIDPattern.MatchString(cfg.VMName) {
			return nil, fmt.Errorf("desktop libvirt vmName %q is invalid", cfg.VMName)
		}
		cfg.LibvirtHost = strings.TrimSpace(cfg.LibvirtHost)
		if cfg.LibvirtHost == "" {
			cfg.LibvirtHost = "raxxaramd"
		}
		cfg.LibvirtUser = strings.TrimSpace(cfg.LibvirtUser)
		if cfg.LibvirtUser == "" {
			cfg.LibvirtUser = "raxxar"
		}
		if cfg.VncPort < 1 || cfg.VncPort > 65535 {
			cfg.VncPort = 15901
		}
		cfg.GoldenSnapshot = strings.TrimSpace(cfg.GoldenSnapshot)
		if cfg.GoldenSnapshot == "" {
			cfg.GoldenSnapshot = "golden"
		}
		if !snapshotNamePattern.MatchString(cfg.GoldenSnapshot) {
			return nil, fmt.Errorf("desktop goldenSnapshot %q is invalid", cfg.GoldenSnapshot)
		}
	case "docker", "noop":
	default:
		return nil, fmt.Errorf("unsupported desktop runtime %q", cfg.Runtime)
	}
	docker := strings.TrimSpace(os.Getenv("RLS_DOCKER"))
	if docker == "" {
		docker = "docker"
	}
	return &desktopSettings{Config: &cfg, Docker: docker}, nil
}

type desktopRuntime interface {
	// Ensure starts (or reattaches to) one sandbox and returns its RFB port.
	Ensure(ctx context.Context, seat string, port int) (int, error)
	Stop(ctx context.Context, seat string) error
	// Snapshot and Restore capture and recover a named guest state.
	Snapshot(ctx context.Context, seat string, name string) error
	Restore(ctx context.Context, seat string, port int, name string) error
}

// dockerDesktopRuntime runs an isolated container with strict argv — no shell,
// no privileged mode, and only a loopback-published VNC port.
// noopDesktopRuntime is the gated-smoke seam: it reports a sandbox without
// starting a container, so the HTTP surface can be verified deterministically.
type noopDesktopRuntime struct{}

func (noopDesktopRuntime) Ensure(_ context.Context, _ string, port int) (int, error) {
	return port, nil
}
func (noopDesktopRuntime) Stop(_ context.Context, _ string) error                     { return nil }
func (noopDesktopRuntime) Snapshot(_ context.Context, _, _ string) error              { return nil }
func (noopDesktopRuntime) Restore(_ context.Context, _ string, _ int, _ string) error { return nil }

type dockerDesktopRuntime struct {
	settings *desktopSettings
}

var snapshotNamePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// runArgs builds strict argv for one sandbox. The shared repo is bind-mounted
// read-write at the same path inside the guest; only a loopback port is published.
func (runtime dockerDesktopRuntime) runArgs(seat string, port int, image string) []string {
	publishHost := runtime.settings.Config.PublishHost
	if strings.TrimSpace(publishHost) == "" {
		publishHost = "127.0.0.1"
	}
	args := []string{
		"run", "-d", "--rm", "--name", "rls-desktop-" + seat,
		"-p", fmt.Sprintf("%s:%d:5900", publishHost, port),
	}
	if root := strings.TrimSpace(runtime.settings.Config.SharedRepoRoot); root != "" {
		args = append(args, "-v", root+":"+root)
	}
	return append(args, image)
}

func (runtime dockerDesktopRuntime) exec(ctx context.Context, args ...string) (string, error) {
	command := exec.CommandContext(ctx, runtime.settings.Docker, args...)
	var stdout, stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr
	if err := command.Run(); err != nil {
		return stdout.String(), fmt.Errorf("%s: %w: %s", args[0], err, strings.TrimSpace(stderr.String()))
	}
	return stdout.String(), nil
}

func (runtime dockerDesktopRuntime) Ensure(ctx context.Context, seat string, port int) (int, error) {
	_, err := runtime.exec(ctx, runtime.runArgs(seat, port, runtime.settings.Config.Image)...)
	if err != nil {
		// Already running is a successful reattach.
		if strings.Contains(err.Error(), "already in use") {
			return port, nil
		}
		return 0, fmt.Errorf("start desktop %s: %w", seat, err)
	}
	return port, nil
}

func (runtime dockerDesktopRuntime) Stop(ctx context.Context, seat string) error {
	_, err := runtime.exec(ctx, "rm", "-f", "rls-desktop-"+seat)
	return err
}

func (runtime dockerDesktopRuntime) Snapshot(ctx context.Context, seat string, name string) error {
	if !snapshotNamePattern.MatchString(name) {
		return fmt.Errorf("invalid snapshot name %q", name)
	}
	_, err := runtime.exec(ctx, "commit", "rls-desktop-"+seat, "rls-desktop-snap:"+name)
	return err
}

func (runtime dockerDesktopRuntime) Restore(ctx context.Context, seat string, port int, name string) error {
	if !snapshotNamePattern.MatchString(name) {
		return fmt.Errorf("invalid snapshot name %q", name)
	}
	_, err := runtime.exec(ctx, "rm", "-f", "rls-desktop-"+seat)
	if err != nil {
		return err
	}
	_, err = runtime.exec(ctx, runtime.runArgs(seat, port, "rls-desktop-snap:"+name)...)
	return err
}

// libvirtDesktopRuntime owns a KVM domain on vmfarm. VNC is bound to the VM
// host's loopback and is forwarded to the daemon host's loopback by an SSH
// tunnel service; the daemon never exposes a VNC port on the LAN.
type libvirtDesktopRuntime struct {
	settings *desktopSettings
}

func (runtime libvirtDesktopRuntime) virsh(ctx context.Context, args ...string) (string, error) {
	remote := "sudo -n virsh " + strings.Join(args, " ")
	sshArgs := []string{
		"-o", "BatchMode=yes",
		"-o", "ConnectTimeout=8",
		runtime.settings.Config.LibvirtHost,
		remote,
	}
	var command *exec.Cmd
	if os.Geteuid() == 0 {
		sudoArgs := append([]string{"-u", runtime.settings.Config.LibvirtUser, "-H", "ssh"}, sshArgs...)
		command = exec.CommandContext(ctx, "sudo", sudoArgs...)
	} else {
		command = exec.CommandContext(ctx, "ssh", sshArgs...)
	}
	var stdout, stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr
	if err := command.Run(); err != nil {
		return stdout.String(), fmt.Errorf("libvirt %s: %w: %s", args[0], err, strings.TrimSpace(stderr.String()))
	}
	return stdout.String(), nil
}

func (runtime libvirtDesktopRuntime) Ensure(ctx context.Context, _ string, _ int) (int, error) {
	cfg := runtime.settings.Config
	state, err := runtime.virsh(ctx, "domstate", cfg.VMName)
	if err == nil {
		switch strings.TrimSpace(state) {
		case "running":
			return cfg.VncPort, nil
		case "paused":
			if _, resumeErr := runtime.virsh(ctx, "resume", cfg.VMName); resumeErr == nil {
				return cfg.VncPort, nil
			}
		}
	}
	if _, err := runtime.virsh(ctx, "start", cfg.VMName); err != nil {
		if !strings.Contains(strings.ToLower(err.Error()), "already active") {
			return 0, fmt.Errorf("start desktop VM %s: %w", cfg.VMName, err)
		}
	}
	return cfg.VncPort, nil
}

func (runtime libvirtDesktopRuntime) Stop(ctx context.Context, _ string) error {
	_, err := runtime.virsh(ctx, "destroy", runtime.settings.Config.VMName)
	if err != nil && !strings.Contains(strings.ToLower(err.Error()), "not running") {
		return err
	}
	return nil
}

// Snapshot uses internal qcow2 snapshots. Do not add `--atomic` here: on this
// libvirt/QEMU pair it can leave the domain paused behind a state-change lock
// even after the snapshot record has been created.
func (runtime libvirtDesktopRuntime) Snapshot(_ context.Context, _ string, name string) error {
	if !snapshotNamePattern.MatchString(name) {
		return fmt.Errorf("invalid snapshot name %q", name)
	}
	cfg := runtime.settings.Config
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, err := runtime.virsh(ctx, "snapshot-create-as", cfg.VMName, name)
	if err != nil && strings.Contains(strings.ToLower(err.Error()), "already exists") {
		return nil
	}
	return err
}

func (runtime libvirtDesktopRuntime) Restore(ctx context.Context, _ string, _ int, name string) error {
	if !snapshotNamePattern.MatchString(name) {
		return fmt.Errorf("invalid snapshot name %q", name)
	}
	_, err := runtime.virsh(ctx, "snapshot-revert", runtime.settings.Config.VMName, name, "--running")
	return err
}

type sandboxState struct {
	ID          string
	Seat        string
	Port        int
	Driver      string
	HumanActive bool
}

type desktopManager struct {
	mu        sync.Mutex
	settings  *desktopSettings
	runtime   desktopRuntime
	sandboxes map[string]*sandboxState
	dial      func(ctx context.Context, address string) (net.Conn, error)
	ledger    *activityLedger
}

func newDesktopManager(settings *desktopSettings, ledger *activityLedger) *desktopManager {
	// Tests and older configs may omit the publish/dial host; default to
	// loopback so a local sandbox keeps working.
	if strings.TrimSpace(settings.Config.PublishHost) == "" {
		settings.Config.PublishHost = "127.0.0.1"
	}
	if strings.TrimSpace(settings.Config.DialHost) == "" {
		settings.Config.DialHost = settings.Config.PublishHost
	}
	manager := &desktopManager{
		settings:  settings,
		sandboxes: map[string]*sandboxState{},
		ledger:    ledger,
		dial: func(ctx context.Context, address string) (net.Conn, error) {
			var dialer net.Dialer
			return dialer.DialContext(ctx, "tcp", address)
		},
	}
	switch settings.Config.Runtime {
	case "docker", "":
		manager.runtime = dockerDesktopRuntime{settings: settings}
	case "libvirt":
		manager.runtime = libvirtDesktopRuntime{settings: settings}
	case "noop":
		manager.runtime = noopDesktopRuntime{}
	}
	return manager
}

func (manager *desktopManager) ensure(ctx context.Context, id string) (*sandboxState, bool) {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	if state, ok := manager.sandboxes[id]; ok {
		// A cached seat may have died (crashed container, removed image). Only a
		// real runtime can be probed; a fake or noop runtime trusts its state.
		switch manager.runtime.(type) {
		case dockerDesktopRuntime, libvirtDesktopRuntime:
			if !manager.sandboxAlive(state) {
				delete(manager.sandboxes, id)
			} else {
				return state, true
			}
		default:
			return state, true
		}
	}
	if manager.runtime == nil || len(manager.settings.Config.SeatPool) == 0 {
		return nil, false
	}
	// Each configured seat owns one sandbox. An arbitrary attachment id is
	// assigned a seat deterministically from the pool.
	pool := manager.settings.Config.SeatPool
	seat := pool[len(manager.sandboxes)%len(pool)]
	for _, candidate := range pool {
		if candidate == id {
			seat = candidate
			break
		}
	}
	low, high := manager.settings.Config.VncPortRange[0], manager.settings.Config.VncPortRange[1]
	port := low + len(manager.sandboxes)
	if port > high {
		port = low
	}
	if manager.runtime == nil {
		return nil, false
	}
	actualPort, err := manager.runtime.Ensure(ctx, seat, port)
	if err != nil || actualPort < 1 {
		return nil, false
	}
	state := &sandboxState{ID: id, Seat: seat, Port: actualPort}
	manager.sandboxes[id] = state
	return state, true
}

func dialHostOf(cfg *desktopConfig) string {
	if host := strings.TrimSpace(cfg.DialHost); host != "" {
		return host
	}
	if host := strings.TrimSpace(cfg.PublishHost); host != "" {
		return host
	}
	return "127.0.0.1"
}

// sandboxAlive reports whether the seat's published VNC port accepts a TCP
// connection on the dial host.
func (manager *desktopManager) sandboxAlive(state *sandboxState) bool {
	dialHost := manager.settings.Config.DialHost
	if strings.TrimSpace(dialHost) == "" {
		dialHost = "127.0.0.1"
	}
	dialer := net.Dialer{Timeout: 700 * time.Millisecond}
	address := net.JoinHostPort(dialHost, strconv.Itoa(state.Port))
	conn, err := dialer.Dial("tcp", address)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

type desktopView struct {
	ID        string  `json:"id"`
	Status    string  `json:"status"`
	Seat      string  `json:"seat"`
	VncURL    string  `json:"vncUrl"`
	ProxyURL  string  `json:"proxyUrl"`
	AssetPath string  `json:"assetPath"`
	Driver    *string `json:"driver"`
	// Kind and Label mirror the mobile cockpit's sandbox list so both surfaces
	// describe the same runtime without guessing from the seat name.
	Kind  string `json:"kind,omitempty"`
	Label string `json:"label,omitempty"`
}

// sandboxKind maps the configured runtime onto the mobile VM vocabulary.
func (settings *desktopSettings) sandboxKind() string {
	switch settings.Config.Runtime {
	case "libvirt":
		return "vm"
	case "docker":
		return "docker"
	default:
		return "vnc"
	}
}

func (manager *desktopManager) views(r *http.Request) []desktopView {
	manager.mu.Lock()
	ids := make([]string, 0, len(manager.sandboxes))
	for id := range manager.sandboxes {
		ids = append(ids, id)
	}
	manager.mu.Unlock()
	views := make([]desktopView, 0, len(ids))
	for _, id := range ids {
		manager.mu.Lock()
		state := manager.sandboxes[id]
		manager.mu.Unlock()
		if state == nil {
			continue
		}
		driver := state.Driver
		if driver == "" {
			driver = "none"
		}
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		wsScheme := "ws"
		if r.TLS != nil {
			wsScheme = "wss"
		}
		var driverPtr *string
		if driver != "none" {
			driverPtr = &driver
		}
		views = append(views, desktopView{
			ID:        state.ID,
			Status:    "running",
			Seat:      state.Seat,
			VncURL:    fmt.Sprintf("%s://%s:%d", wsScheme, dialHostOf(manager.settings.Config), state.Port),
			ProxyURL:  fmt.Sprintf("%s://%s/ws/desktop/%s", scheme, r.Host, state.ID),
			AssetPath: manager.settings.Config.UI.NoVncAssetPath,
			Driver:    driverPtr,
			Kind:      manager.settings.sandboxKind(),
			Label:     manager.settings.Config.VMName,
		})
	}
	return views
}

// viewsFor narrows the sandbox list to one id so a VM connection can address
// its own sandbox instead of whichever seat happens to sort first.
func (manager *desktopManager) viewsFor(r *http.Request, id string) []desktopView {
	for _, view := range manager.views(r) {
		if view.ID == id {
			return []desktopView{view}
		}
	}
	return nil
}

func desktopSandboxesHandler(manager *desktopManager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "sandboxes require GET"})
			return
		}
		if connection := r.URL.Query().Get("connection"); connection != "" {
			if !desktopIDPattern.MatchString(connection) {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid connection"})
				return
			}
			if _, ok := manager.ensure(r.Context(), connection); !ok {
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "sandbox unavailable"})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"sandboxes": manager.viewsFor(r, connection)})
			return
		}
		// Listing is the attach point: ensure one sandbox per configured seat.
		for _, seat := range manager.settings.Config.SeatPool {
			_, _ = manager.ensure(r.Context(), seat)
		}
		writeJSON(w, http.StatusOK, map[string]any{"sandboxes": manager.views(r)})
	}
}

type desktopConnectRequest struct {
	ConnectionID string            `json:"connectionId"`
	Kind         string            `json:"kind"`
	Purpose      string            `json:"purpose"`
	Repo         string            `json:"repo"`
	Directory    string            `json:"directory"`
	Workspace    string            `json:"workspace"`
	EnvProfile   map[string]string `json:"envProfile"`
}

// desktopConnectHandler binds a saved VM connection to a sandbox. The runtime
// and env profile stay daemon-side; the response only carries the public view.
func desktopConnectHandler(manager *desktopManager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "connect requires POST"})
			return
		}
		if r.ContentLength > int64(desktopActionMax) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "connect too large"})
			return
		}
		var request desktopConnectRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, int64(desktopActionMax))).Decode(&request); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid connect"})
			return
		}
		id := strings.TrimSpace(request.ConnectionID)
		if id == "" {
			if len(manager.settings.Config.SeatPool) == 0 {
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "sandbox unavailable"})
				return
			}
			id = manager.settings.Config.SeatPool[0]
		}
		if !desktopIDPattern.MatchString(id) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid connection"})
			return
		}
		if _, ok := manager.ensure(r.Context(), id); !ok {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "sandbox unavailable"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"connectionId": id,
			"kind":         manager.settings.sandboxKind(),
			"purpose":      strings.TrimSpace(request.Purpose),
			"workspace":    request.Workspace,
			"sandboxes":    manager.viewsFor(r, id),
		})
	}
}

type desktopDriverRequest struct {
	Driver string `json:"driver"`
}

// desktopDriverHandler sets the AI/human driver without an input action. Human
// priority still wins: an AI request cannot override an active human seat.
func desktopDriverHandler(manager *desktopManager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "driver requires POST"})
			return
		}
		id := r.PathValue("id")
		if !desktopIDPattern.MatchString(id) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid sandbox id"})
			return
		}
		if r.ContentLength > int64(desktopActionMax) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "driver too large"})
			return
		}
		var request desktopDriverRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, int64(desktopActionMax))).Decode(&request); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid driver"})
			return
		}
		if request.Driver != "human" && request.Driver != "ai" && request.Driver != "none" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "driver must be human, ai or none"})
			return
		}
		state, ok := manager.ensure(r.Context(), id)
		if !ok {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "sandbox unavailable"})
			return
		}
		manager.mu.Lock()
		switch request.Driver {
		case "human":
			state.HumanActive = true
			state.Driver = ""
		case "ai":
			if !state.HumanActive {
				state.Driver = "ai"
			}
		case "none":
			state.HumanActive = false
			state.Driver = ""
		}
		driver := state.Driver
		manager.mu.Unlock()
		result := map[string]any{"ok": true}
		if driver == "" {
			result["driver"] = nil
		} else {
			result["driver"] = driver
		}
		writeJSON(w, http.StatusOK, result)
	}
}

type desktopInputRequest struct {
	Driver string         `json:"driver"`
	Action map[string]any `json:"action"`
}

// desktopInputHandler serialises GUI input and enforces human priority: a human
// action clears the AI driver and cannot be overridden until the AI reacquires.
func desktopInputHandler(manager *desktopManager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "desktop input requires POST"})
			return
		}
		id := r.PathValue("id")
		if !desktopIDPattern.MatchString(id) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid sandbox id"})
			return
		}
		if r.ContentLength > int64(desktopActionMax) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "input too large"})
			return
		}
		var request desktopInputRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, int64(desktopActionMax))).Decode(&request); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid input"})
			return
		}
		if request.Driver != "human" && request.Driver != "ai" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "driver must be human or ai"})
			return
		}
		state, ok := manager.ensure(r.Context(), id)
		if !ok {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "sandbox unavailable"})
			return
		}

		actionType, _ := request.Action["type"].(string)
		manager.mu.Lock()
		if request.Driver == "human" {
			// A release hands driving back; any other human input takes priority.
			state.HumanActive = actionType != "release"
			state.Driver = ""
		} else if !state.HumanActive {
			state.Driver = "ai"
		}
		driver := state.Driver
		actor := activityActor{Kind: request.Driver, ID: "desktop-" + state.Seat, DisplayName: "Desktop " + state.Seat}
		channel := "visual"
		manager.mu.Unlock()

		if manager.ledger != nil {
			manager.ledger.Append(activityInput{
				Actor:   actor,
				Channel: channel,
				Target:  activityTarget{Kind: "sandbox", ID: id},
				Action:  "input",
			})
		}
		result := map[string]any{"ok": true}
		if driver == "" {
			result["driver"] = nil
		} else {
			result["driver"] = driver
		}
		writeJSON(w, http.StatusOK, result)
	}
}

// desktopDetachHandler stops a sandbox and drops it from the manager. Detach is
// explicit: a sandbox is never reaped while a seat is still attached.
func desktopDetachHandler(manager *desktopManager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "detach requires POST"})
			return
		}
		id := r.PathValue("id")
		if !desktopIDPattern.MatchString(id) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid sandbox id"})
			return
		}
		manager.mu.Lock()
		state, ok := manager.sandboxes[id]
		manager.mu.Unlock()
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "sandbox not attached"})
			return
		}
		if err := manager.runtime.Stop(r.Context(), state.Seat); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "detach failed"})
			return
		}
		manager.mu.Lock()
		delete(manager.sandboxes, id)
		manager.mu.Unlock()
		if manager.ledger != nil {
			manager.ledger.Append(activityInput{
				Actor:   activityActor{Kind: "human", ID: "desktop-" + state.Seat, DisplayName: "Desktop " + state.Seat},
				Channel: "visual",
				Target:  activityTarget{Kind: "sandbox", ID: id},
				Action:  "detach",
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
	}
}

// desktopSnapshotHandler records a named snapshot; desktopRestoreHandler
// recovers one. Names are constrained so a snapshot cannot escape its directory.
func desktopSnapshotHandler(manager *desktopManager) http.HandlerFunc {
	return desktopSnapshotRequest(manager, false)
}

func desktopRestoreHandler(manager *desktopManager) http.HandlerFunc {
	return desktopSnapshotRequest(manager, true)
}

func desktopSnapshotRequest(manager *desktopManager, restore bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "snapshot requires POST"})
			return
		}
		id := r.PathValue("id")
		if !desktopIDPattern.MatchString(id) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid sandbox id"})
			return
		}
		var request struct {
			Name string `json:"name"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, int64(desktopActionMax))).Decode(&request); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid snapshot request"})
			return
		}
		if !snapshotNamePattern.MatchString(request.Name) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid snapshot name"})
			return
		}
		dir := strings.TrimSpace(manager.settings.Config.SnapshotDir)
		if dir == "" {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "snapshots not configured"})
			return
		}
		state, ok := manager.ensure(r.Context(), id)
		if !ok {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "sandbox unavailable"})
			return
		}
		if restore {
			if err := manager.runtime.Restore(r.Context(), state.Seat, state.Port, request.Name); err != nil {
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "restore failed"})
				return
			}
		} else {
			if err := manager.runtime.Snapshot(r.Context(), state.Seat, request.Name); err != nil {
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "snapshot failed"})
				return
			}
			record := map[string]any{
				"id": id, "seat": state.Seat, "name": request.Name,
				"at": time.Now().UTC().Format(time.RFC3339),
			}
			body, _ := json.Marshal(record)
			if err := os.WriteFile(filepath.Join(dir, request.Name+".json"), body, 0o600); err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "snapshot record failed"})
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "name": request.Name})
	}
}

// desktopWSHandler proxies websocket bytes to the container's loopback RFB port.
// It follows the websockify contract: browser binary frames are raw RFB bytes.
func desktopWSHandler(manager *desktopManager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if origin := r.Header.Get("Origin"); origin != "" && !isLoopbackOrigin(origin) {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		id := r.PathValue("id")
		if !desktopIDPattern.MatchString(id) {
			http.Error(w, "invalid sandbox", http.StatusBadRequest)
			return
		}
		state, ok := manager.ensure(r.Context(), id)
		if !ok {
			http.Error(w, "sandbox unavailable", http.StatusServiceUnavailable)
			return
		}
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
			OriginPatterns: []string{"127.0.0.1:*", "localhost:*", "\\[::1\\]:*"},
		})
		if err != nil {
			return
		}
		defer conn.Close(websocket.StatusNormalClosure, "bye")
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		upstream, err := manager.dial(ctx, net.JoinHostPort(dialHostOf(manager.settings.Config), strconv.Itoa(state.Port)))
		if err != nil {
			_ = conn.Close(websocket.StatusInternalError, "vnc unavailable")
			return
		}
		defer upstream.Close()

		var once sync.Once
		stop := func() { once.Do(cancel) }
		go func() {
			defer stop()
			buf := make([]byte, 32<<10)
			for {
				n, err := upstream.Read(buf)
				if n > 0 {
					if writeErr := conn.Write(ctx, websocket.MessageBinary, buf[:n]); writeErr != nil {
						return
					}
				}
				if err != nil {
					return
				}
			}
		}()
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			if _, err := upstream.Write(data); err != nil {
				return
			}
		}
	}
}

func desktopPort(value string) (int, error) {
	port, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil || port < 1 || port > 65535 {
		return 0, fmt.Errorf("invalid desktop port %q", value)
	}
	return port, nil
}
