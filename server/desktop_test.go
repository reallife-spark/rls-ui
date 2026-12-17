package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/coder/websocket"
)

type stubDesktopRuntime struct {
	ensures   int
	stops     int
	snapshots []string
	restores  []string
}

func (runtime *stubDesktopRuntime) Ensure(_ context.Context, _ string, port int) (int, error) {
	runtime.ensures++
	return port, nil
}
func (runtime *stubDesktopRuntime) Stop(_ context.Context, _ string) error {
	runtime.stops++
	return nil
}
func (runtime *stubDesktopRuntime) Snapshot(_ context.Context, _ string, name string) error {
	runtime.snapshots = append(runtime.snapshots, name)
	return nil
}
func (runtime *stubDesktopRuntime) Restore(_ context.Context, _ string, _ int, name string) error {
	runtime.restores = append(runtime.restores, name)
	return nil
}

func desktopTestManager(t *testing.T, withLedger bool) *desktopManager {
	t.Helper()
	settings := &desktopSettings{Config: &desktopConfig{
		Enabled: true, Runtime: "docker", Image: "rls/desktop:test",
		SeatPool: []string{"desk-1"}, VncPortRange: []int{5900, 5999},
	}}
	settings.Config.UI.NoVncAssetPath = "./novnc/"
	var ledger *activityLedger
	if withLedger {
		var err error
		ledger, err = newActivityLedger(filepath.Join(t.TempDir(), "activity.jsonl"), 20)
		if err != nil {
			t.Fatal(err)
		}
	}
	manager := newDesktopManager(settings, ledger)
	manager.runtime = &stubDesktopRuntime{}
	return manager
}

func TestLoadDesktopConfigIsOptionalAndDisabledByDefault(t *testing.T) {
	dir := t.TempDir()
	missing := filepath.Join(dir, "daemon.json")
	got, err := loadDesktopConfig(missing)
	if err != nil || got != nil {
		t.Fatalf("missing = %v, %v; want nil, nil", got, err)
	}

	path := filepath.Join(dir, "daemon.json")
	if err := os.WriteFile(path, []byte(`{"desktop":{"enabled":false}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if disabled, err := loadDesktopConfig(path); err != nil || disabled != nil {
		t.Fatalf("disabled = %v, %v", disabled, err)
	}

	if err := os.WriteFile(path, []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	sibling := filepath.Join(dir, "desktop.json")
	if err := os.WriteFile(sibling, []byte(`{"enabled":true,"image":"rls/desktop:test"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadDesktopConfig(path)
	if err != nil || cfg == nil || cfg.Config.Image != "rls/desktop:test" || cfg.Config.Runtime != "docker" {
		t.Fatalf("sibling = %+v, %v", cfg, err)
	}
	if len(cfg.Config.SeatPool) != 1 || cfg.Config.VncPortRange[0] != 5900 {
		t.Fatalf("defaults = %+v", cfg.Config)
	}
}

func TestLoadDesktopConfigLibvirtDefaults(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "daemon.json")
	if err := os.WriteFile(path, []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	sibling := filepath.Join(dir, "desktop.json")
	body := `{"enabled":true,"runtime":"libvirt","vmName":"rls-desktop-1"}`
	if err := os.WriteFile(sibling, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadDesktopConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg == nil || cfg.Config.Runtime != "libvirt" || cfg.Config.VMName != "rls-desktop-1" {
		t.Fatalf("config = %+v", cfg)
	}
	if cfg.Config.LibvirtHost != "raxxaramd" || cfg.Config.LibvirtUser != "raxxar" {
		t.Errorf("libvirt SSH defaults = %+v", cfg.Config)
	}
	if cfg.Config.VncPort != 15901 || cfg.Config.GoldenSnapshot != "golden" {
		t.Errorf("libvirt VNC/snapshot defaults = %+v", cfg.Config)
	}
}

func TestLoadDesktopConfigRejectsInvalidLibvirtNames(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "daemon.json")
	if err := os.WriteFile(path, []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	sibling := filepath.Join(dir, "desktop.json")
	for _, body := range []string{
		`{"enabled":true,"runtime":"libvirt","vmName":"../escape"}`,
		`{"enabled":true,"runtime":"libvirt","vmName":"rls-desktop-1","goldenSnapshot":"../escape"}`,
		`{"enabled":true,"runtime":"unknown","vmName":"rls-desktop-1"}`,
	} {
		if err := os.WriteFile(sibling, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadDesktopConfig(path); err == nil {
			t.Errorf("accepted invalid desktop config %s", body)
		}
	}
}

func TestLibvirtSnapshotStaysInternalAndUnatomic(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("uses the non-root ssh path")
	}
	dir := t.TempDir()
	logPath := filepath.Join(dir, "ssh-args")
	script := filepath.Join(dir, "ssh")
	body := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> " + logPath + "\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	settings := &desktopSettings{Config: &desktopConfig{
		Runtime: "libvirt", VMName: "rls-desktop-1", LibvirtHost: "raxxaramd",
		LibvirtUser: "raxxar", VncPort: 15901, GoldenSnapshot: "golden",
	}}
	runtime := libvirtDesktopRuntime{settings: settings}
	if err := runtime.Snapshot(context.Background(), "desk-1", "golden"); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	got := string(data)
	if !strings.Contains(got, "snapshot-create-as rls-desktop-1 golden") {
		t.Fatalf("snapshot command = %q", got)
	}
	if strings.Contains(got, "--atomic") {
		t.Fatalf("snapshot must not use --atomic: %q", got)
	}
}

func TestDesktopSandboxesStartsOneContainerAndReportsLoopbackURLs(t *testing.T) {
	manager := desktopTestManager(t, false)
	req := httptest.NewRequest(http.MethodGet, "/api/desktop/sandboxes", nil)
	rec := httptest.NewRecorder()
	desktopSandboxesHandler(manager)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Sandboxes []desktopView `json:"sandboxes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Sandboxes) != 1 {
		t.Fatalf("sandboxes = %+v", payload.Sandboxes)
	}
	sandbox := payload.Sandboxes[0]
	if sandbox.ID != "desk-1" || sandbox.Seat != "desk-1" || sandbox.Status != "running" {
		t.Fatalf("sandbox = %+v", sandbox)
	}
	if !strings.HasPrefix(sandbox.VncURL, "ws://127.0.0.1:") {
		t.Fatalf("vnc url = %s", sandbox.VncURL)
	}
	if !strings.HasSuffix(sandbox.ProxyURL, "/ws/desktop/desk-1") {
		t.Fatalf("proxy url = %s", sandbox.ProxyURL)
	}
	if sandbox.Driver != nil {
		t.Fatalf("driver = %v; want null", sandbox.Driver)
	}
}

func TestDesktopInputHumanPriorityAndLedger(t *testing.T) {
	manager := desktopTestManager(t, true)
	post := func(driver string) int {
		body := `{"driver":"` + driver + `","action":{"type":"key","key":"Enter"}}`
		req := httptest.NewRequest(http.MethodPost, "/api/desktop/desk-1/input", strings.NewReader(body))
		req.SetPathValue("id", "desk-1")
		rec := httptest.NewRecorder()
		desktopInputHandler(manager)(rec, req)
		return rec.Code
	}
	if code := post("ai"); code != http.StatusOK {
		t.Fatalf("ai input status = %d", code)
	}
	manager.mu.Lock()
	driver := manager.sandboxes["desk-1"].Driver
	manager.mu.Unlock()
	if driver != "ai" {
		t.Fatalf("driver after ai = %q; want ai", driver)
	}
	if code := post("human"); code != http.StatusOK {
		t.Fatalf("human input status = %d", code)
	}
	manager.mu.Lock()
	driver = manager.sandboxes["desk-1"].Driver
	manager.mu.Unlock()
	if driver != "" {
		t.Fatalf("driver after human = %q; want released", driver)
	}
	if code := post("ai"); code != http.StatusOK {
		t.Fatalf("second ai status = %d", code)
	}
	manager.mu.Lock()
	driver = manager.sandboxes["desk-1"].Driver
	manager.mu.Unlock()
	if driver != "" {
		t.Fatalf("driver after takeover = %q; want human still driving", driver)
	}
	records := manager.ledger.Recent(10)
	if len(records) != 3 {
		t.Fatalf("ledger records = %d; want 3", len(records))
	}
	if records[0].Target.Kind != "sandbox" || records[0].Channel != "visual" || records[0].Actor.Kind != "ai" {
		t.Fatalf("record = %+v", records[0])
	}
}

func TestDesktopReleaseRestoresAIDriving(t *testing.T) {
	manager := desktopTestManager(t, false)
	post := func(driver, actionType string) map[string]any {
		t.Helper()
		body := `{"driver":"` + driver + `","action":{"type":"` + actionType + `"}}`
		req := httptest.NewRequest(http.MethodPost, "/api/desktop/desk-1/input", strings.NewReader(body))
		req.SetPathValue("id", "desk-1")
		rec := httptest.NewRecorder()
		desktopInputHandler(manager)(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
		}
		var result map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	post("human", "takeover")
	if result := post("human", "release"); result["driver"] != nil {
		t.Fatalf("driver after release = %v; want null", result["driver"])
	}
	if result := post("ai", "key"); result["driver"] != "ai" {
		t.Fatalf("driver after release then ai = %v; want ai", result["driver"])
	}
}

func TestDesktopInputValidatesSandboxIDAndDriver(t *testing.T) {
	manager := desktopTestManager(t, false)
	for _, body := range []string{
		`{"driver":"root","action":{}}`,
		`{"driver":"ai","action":{}}`,
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/desktop/../input", strings.NewReader(body))
		req.SetPathValue("id", "../escape")
		rec := httptest.NewRecorder()
		desktopInputHandler(manager)(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("bad request status = %d for %s", rec.Code, body)
		}
	}
}

func TestDesktopWSHandlerProxiesRFBBytes(t *testing.T) {
	manager := desktopTestManager(t, false)
	state, ok := manager.ensure(context.Background(), "desk-1")
	if !ok {
		t.Fatal("ensure failed")
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	manager.dial = func(ctx context.Context, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", listener.Addr().String())
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /ws/desktop/{id}", desktopWSHandler(manager))
	server := httptest.NewServer(mux)
	defer server.Close()
	conn, _, err := websocket.Dial(context.Background(),
		"ws"+strings.TrimPrefix(server.URL, "http")+"/ws/desktop/"+state.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "bye")

	upstream, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer upstream.Close()
	if err := conn.Write(context.Background(), websocket.MessageBinary, []byte("RFB 003.008\n")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 32)
	n, err := upstream.Read(buf)
	if err != nil || string(buf[:n]) != "RFB 003.008\n" {
		t.Fatalf("upstream read = %q, %v", buf[:n], err)
	}
	if _, err := upstream.Write([]byte("pong")); err != nil {
		t.Fatal(err)
	}
	_, data, err := conn.Read(context.Background())
	if err != nil || string(data) != "pong" {
		t.Fatalf("client read = %q, %v", data, err)
	}
}

func TestDesktopDetachStopsRuntimeAndRemovesSandbox(t *testing.T) {
	manager := desktopTestManager(t, false)
	stub := manager.runtime.(*stubDesktopRuntime)
	if _, ok := manager.ensure(context.Background(), "desk-1"); !ok {
		t.Fatal("ensure failed")
	}
	req := httptest.NewRequest(http.MethodPost, "/api/desktop/desk-1/detach", nil)
	req.SetPathValue("id", "desk-1")
	rec := httptest.NewRecorder()
	desktopDetachHandler(manager)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if stub.stops != 1 {
		t.Fatalf("stops = %d; want 1", stub.stops)
	}
	manager.mu.Lock()
	_, exists := manager.sandboxes["desk-1"]
	manager.mu.Unlock()
	if exists {
		t.Fatal("sandbox still present after detach")
	}
}

func TestDesktopSnapshotWritesNamedRecordAndRestoreReadsIt(t *testing.T) {
	manager := desktopTestManager(t, false)
	dir := t.TempDir()
	manager.settings.Config.SnapshotDir = dir
	stub := manager.runtime.(*stubDesktopRuntime)
	if _, ok := manager.ensure(context.Background(), "desk-1"); !ok {
		t.Fatal("ensure failed")
	}
	post := func(action, name string) int {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/desktop/desk-1/"+action,
			strings.NewReader(`{"name":"`+name+`"}`))
		req.SetPathValue("id", "desk-1")
		rec := httptest.NewRecorder()
		if action == "snapshot" {
			desktopSnapshotHandler(manager)(rec, req)
		} else {
			desktopRestoreHandler(manager)(rec, req)
		}
		return rec.Code
	}
	if code := post("snapshot", "before-review"); code != http.StatusOK {
		t.Fatalf("snapshot status = %d", code)
	}
	if len(stub.snapshots) != 1 || stub.snapshots[0] != "before-review" {
		t.Fatalf("runtime snapshots = %v", stub.snapshots)
	}
	matches, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil || len(matches) != 1 {
		t.Fatalf("snapshot records = %v, %v", matches, err)
	}
	if code := post("restore", "before-review"); code != http.StatusOK {
		t.Fatalf("restore status = %d", code)
	}
	if len(stub.restores) != 1 || stub.restores[0] != "before-review" {
		t.Fatalf("runtime restores = %v", stub.restores)
	}
	// A name that escapes the snapshot directory must be rejected.
	if code := post("snapshot", "../../escape"); code != http.StatusBadRequest {
		t.Fatalf("escape status = %d; want 400", code)
	}
}

func TestDesktopEnsureUsesEachConfiguredSeat(t *testing.T) {
	settings := &desktopSettings{Config: &desktopConfig{
		Enabled: true, Runtime: "docker", Image: "rls/desktop:test",
		SeatPool: []string{"desk-1", "desk-2"}, VncPortRange: []int{5900, 5999},
	}}
	manager := newDesktopManager(settings, nil)
	manager.runtime = &stubDesktopRuntime{}
	req := httptest.NewRequest(http.MethodGet, "/api/desktop/sandboxes", nil)
	rec := httptest.NewRecorder()
	desktopSandboxesHandler(manager)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	manager.mu.Lock()
	first := *manager.sandboxes["desk-1"]
	second := *manager.sandboxes["desk-2"]
	manager.mu.Unlock()
	if first.Seat != "desk-1" || second.Seat != "desk-2" {
		t.Fatalf("seats = %q, %q; want desk-1, desk-2", first.Seat, second.Seat)
	}
	if first.Port == second.Port {
		t.Fatalf("ports collide: %d", first.Port)
	}
}

func TestDockerEnsureBindMountsSharedRepoAndPublishesLoopback(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "args.log")
	script := filepath.Join(dir, "docker")
	body := "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"" + logPath + "\"\n"
	if err := os.WriteFile(script, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
	settings := &desktopSettings{
		Config: &desktopConfig{Image: "rls/desktop:test", SharedRepoRoot: "/srv/home"},
		Docker: script,
	}
	runtime := dockerDesktopRuntime{settings: settings}
	port, err := runtime.Ensure(context.Background(), "desk-1", 5900)
	if err != nil || port != 5900 {
		t.Fatalf("ensure = %d, %v", port, err)
	}
	args, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	text := string(args)
	if !strings.Contains(text, "-v\n/srv/home:/srv/home") {
		t.Fatalf("argv lacks shared-repo bind mount: %q", text)
	}
	if !strings.Contains(text, "127.0.0.1:5900:5900") {
		t.Fatalf("argv lacks loopback publish: %q", text)
	}
}

func TestDesktopConnectBindsAConnectionToItsSandbox(t *testing.T) {
	manager := desktopTestManager(t, false)
	body := strings.NewReader(`{"connectionId":"vmc_test","kind":"docker","purpose":"Managed container","workspace":"vm"}`)
	req := httptest.NewRequest(http.MethodPost, "/api/desktop/connect", body)
	req.Header.Set("content-type", "application/json")
	rec := httptest.NewRecorder()
	desktopConnectHandler(manager)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		ConnectionID string        `json:"connectionId"`
		Sandboxes    []desktopView `json:"sandboxes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.ConnectionID != "vmc_test" || len(payload.Sandboxes) != 1 || payload.Sandboxes[0].ID != "vmc_test" {
		t.Fatalf("connect payload = %+v", payload)
	}
	if payload.Sandboxes[0].Kind != "docker" {
		t.Fatalf("kind = %q", payload.Sandboxes[0].Kind)
	}
}

func TestDesktopSandboxesConnectionQueryReturnsOnlyThatSandbox(t *testing.T) {
	manager := desktopTestManager(t, false)
	req := httptest.NewRequest(http.MethodGet, "/api/desktop/sandboxes?connection=vmc_two", nil)
	rec := httptest.NewRecorder()
	desktopSandboxesHandler(manager)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Sandboxes []desktopView `json:"sandboxes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Sandboxes) != 1 || payload.Sandboxes[0].ID != "vmc_two" {
		t.Fatalf("sandboxes = %+v", payload.Sandboxes)
	}
}

func TestDesktopDriverHonoursHumanPriority(t *testing.T) {
	manager := desktopTestManager(t, false)
	post := func(driver string) (int, map[string]any) {
		req := httptest.NewRequest(http.MethodPost, "/api/desktop/desk-1/driver", strings.NewReader(`{"driver":"`+driver+`"}`))
		req.SetPathValue("id", "desk-1")
		rec := httptest.NewRecorder()
		desktopDriverHandler(manager)(rec, req)
		var payload map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &payload)
		return rec.Code, payload
	}
	if code, payload := post("ai"); code != http.StatusOK || payload["driver"] != "ai" {
		t.Fatalf("ai -> %d %+v", code, payload)
	}
	if code, payload := post("human"); code != http.StatusOK || payload["driver"] != nil {
		t.Fatalf("human -> %d %+v", code, payload)
	}
	if code, payload := post("ai"); code != http.StatusOK || payload["driver"] != nil {
		t.Fatalf("ai must not override human -> %d %+v", code, payload)
	}
	if code, payload := post("none"); code != http.StatusOK || payload["driver"] != nil {
		t.Fatalf("none -> %d %+v", code, payload)
	}
	if code, _ := post("robot"); code != http.StatusBadRequest {
		t.Fatalf("invalid driver status = %d; want 400", code)
	}
}
