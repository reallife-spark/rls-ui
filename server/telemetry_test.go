package main

import (
	"context"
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

func TestLoadTelemetryConfigIsAdditive(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "daemon.json")
	body := `{"telemetry":{"intervalMs":9000,"nodes":[{"id":"raxxar","role":"CUDA","local":true},{"id":"agx32","agentUrl":"http://127.0.0.1:8791/sample"}]}}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadTelemetryConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg == nil || len(cfg.Nodes) != 2 {
		t.Fatalf("config = %+v", cfg)
	}
	if cfg.interval() != telemetryMaxInterval {
		t.Errorf("interval = %v, want clamped %v", cfg.interval(), telemetryMaxInterval)
	}
	if cfg.Nodes[0].Role != "CUDA" || cfg.Nodes[0].VRAM != "n/a" {
		t.Errorf("node defaults = %+v", cfg.Nodes[0])
	}
	if cfg.Nodes[1].AgentURL == "" {
		t.Error("agent URL dropped")
	}
}

func TestLoadTelemetryConfigRejectsBadNodes(t *testing.T) {
	dir := t.TempDir()
	for _, body := range []string{
		`{"telemetry":{"nodes":[{"id":"x"},{"id":"x"}]}}`,
		`{"telemetry":{"nodes":[{"id":"x"}]}}`,
		`{"telemetry":{"nodes":[{"agentUrl":"http://localhost"}]}}`,
		`{"telemetry":{"nodes":[{"id":"x","agentUrl":"ftp://host"}]}}`,
	} {
		path := filepath.Join(dir, "daemon.json")
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadTelemetryConfig(path); err == nil {
			t.Errorf("accepted invalid config %s", body)
		}
	}
	if cfg, err := loadTelemetryConfig(filepath.Join(dir, "missing.json")); err != nil || cfg != nil {
		t.Errorf("missing config = %+v, %v", cfg, err)
	}
}

func TestParseProcStatComputesPerCoreDeltas(t *testing.T) {
	first := "cpu  10 0 5 85 0 0 0 0\ncpu0 5 0 2 93 0 0 0 0\n"
	second := "cpu  20 0 10 170 0 0 0 0\ncpu0 10 0 5 185 0 0 0 0\n"
	before, _ := parseProcStat(first)
	after, cores := parseProcStat(second)
	if before.total == 0 || after.total == 0 {
		t.Fatal("counters not parsed")
	}
	// 100 ticks elapsed, 85 of them idle, so 15% busy.
	if cpu := percentDelta(after, before); cpu != 15 {
		t.Errorf("cpu = %d, want 15", cpu)
	}
	if got := percentDelta(cores[0], cpuCounter{}); got < 0 || got > 100 {
		t.Errorf("core0 = %d", got)
	}
}

func TestParseMemInfo(t *testing.T) {
	data := "MemTotal:       1000000 kB\nMemAvailable:    250000 kB\n"
	if got := parseMemInfo(data); got != 75 {
		t.Errorf("mem = %d, want 75", got)
	}
}

func TestTelemetryAgentFailureMarksSampleStale(t *testing.T) {
	cfg := &TelemetryConfig{IntervalMS: 500, Nodes: []telemetryNodeConfig{{
		ID: "agx32", Role: "peer", AgentURL: "http://127.0.0.1:1/sample",
	}}}
	sampler := newTelemetrySampler(cfg)
	samples := sampler.snapshot()
	if len(samples) != 1 || !samples[0].Stale || samples[0].ID != "agx32" {
		t.Fatalf("sample = %+v", samples)
	}
}

func TestTelemetryAgentPublishesDetail(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(telemetrySample{
			CPU: 42, GPU: 71, Mem: 33, Temp: 66,
			Cores:     []int{10, 20, 30, 40},
			Processes: []telemetryProcess{{Name: "python", PID: 7, GpuMem: "2 GB"}},
			Throttled: true,
		})
	}))
	defer agent.Close()
	cfg := &TelemetryConfig{Nodes: []telemetryNodeConfig{{ID: "raxxar", Role: "CUDA", AgentURL: agent.URL}}}
	samples := newTelemetrySampler(cfg).snapshot()
	got := samples[0]
	if got.ID != "raxxar" || got.Role != "CUDA" || got.CPU != 42 || got.GPU != 71 ||
		len(got.Cores) != 4 || len(got.Processes) != 1 || !got.Throttled || got.Stale {
		t.Fatalf("sample = %+v", got)
	}
}

func TestTelemetryAgentVRAMOverridesNodeFallback(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(telemetrySample{CPU: 1, GPU: 2, Mem: 3, Temp: 4, VRAM: "1/4 GB"})
	}))
	defer agent.Close()
	cfg := &TelemetryConfig{Nodes: []telemetryNodeConfig{{
		ID: "vmfarm", Role: "Sandbox / KVM host", VRAM: "4 GB", AgentURL: agent.URL,
	}}}
	got := newTelemetrySampler(cfg).snapshot()[0]
	if got.VRAM != "1/4 GB" {
		t.Fatalf("vram = %q, want agent value", got.VRAM)
	}
}

func TestTelemetryWSHandlerRejectsForeignOrigin(t *testing.T) {
	server := httptest.NewServer(telemetryWSHandler(&TelemetryConfig{
		IntervalMS: 500, Nodes: []telemetryNodeConfig{{ID: "agx32"}},
	}, "https://real-life.dev"))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, response, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/ws/telemetry",
		&websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{"https://evil.example"}}})
	if conn != nil {
		conn.Close(websocket.StatusPolicyViolation, "bye")
	}
	if err == nil || response == nil || response.StatusCode != http.StatusForbidden {
		t.Fatalf("foreign origin: response=%+v err=%v", response, err)
	}
}

func TestSampleLocalKeepsCoreIndexesAndHonorsThrottle(t *testing.T) {
	dir := t.TempDir()
	procRoot := filepath.Join(dir, "proc")
	thermal := filepath.Join(procRoot, "sys", "class", "thermal", "thermal_zone0")
	if err := os.MkdirAll(thermal, 0o755); err != nil {
		t.Fatal(err)
	}
	stat := filepath.Join(dir, "stat")
	mem := filepath.Join(dir, "meminfo")
	first := "cpu  0 0 0 0 0 0 0 0\ncpu0 0 0 0 0 0 0 0 0\ncpu1 0 0 0 0 0 0 0 0\n"
	second := "cpu  60 0 0 140 0 0 0 0\ncpu0 50 0 0 50 0 0 0 0\ncpu1 10 0 0 90 0 0 0 0\n"
	if err := os.WriteFile(stat, []byte(first), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mem, []byte("MemTotal: 1000 kB\nMemAvailable: 500 kB\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(thermal, "temp"), []byte("95000\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	sampler := &telemetrySampler{
		agents:   []telemetryNodeConfig{{ID: "local", Role: "host", ThrottleC: 95}},
		client:   &http.Client{Timeout: telemetryAgentTimeout},
		procStat: stat, procMem: mem, procRoot: procRoot, sysRoot: filepath.Join(procRoot, "sys"),
		prevCore: map[int]cpuCounter{}, last: map[string]telemetrySample{},
	}
	sampler.snapshot() // prime the delta counters
	if err := os.WriteFile(stat, []byte(second), 0o600); err != nil {
		t.Fatal(err)
	}
	sample := sampler.snapshot()[0]
	if len(sample.Cores) != 2 || sample.Cores[0] != 50 || sample.Cores[1] != 10 {
		t.Errorf("cores = %v, want [50 10] in index order", sample.Cores)
	}
	if !sample.Throttled || sample.Temp != 95 {
		t.Errorf("thermal = %d/%v, want 95/true", sample.Temp, sample.Throttled)
	}
}

func TestTelemetryAgentCapsDetailArrays(t *testing.T) {
	cores := make([]int, 100)
	processes := make([]telemetryProcess, 20)
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(telemetrySample{Cores: cores, Processes: processes})
	}))
	defer agent.Close()
	cfg := &TelemetryConfig{Nodes: []telemetryNodeConfig{{ID: "chatty", AgentURL: agent.URL}}}
	sample := newTelemetrySampler(cfg).snapshot()[0]
	if len(sample.Cores) != telemetryMaxCores {
		t.Errorf("cores = %d, want %d", len(sample.Cores), telemetryMaxCores)
	}
	if len(sample.Processes) != telemetryMaxProcesses {
		t.Errorf("processes = %d, want %d", len(sample.Processes), telemetryMaxProcesses)
	}
}

func TestTelemetryAgentPollingIsConcurrent(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(300 * time.Millisecond)
		_, _ = w.Write([]byte(`{"cpu":1,"gpu":1,"mem":1,"vram":"n/a","temp":1,"role":"test"}`))
	}))
	defer agent.Close()
	cfg := &TelemetryConfig{Nodes: []telemetryNodeConfig{
		{ID: "a", AgentURL: agent.URL}, {ID: "b", AgentURL: agent.URL},
	}}
	start := time.Now()
	samples := newTelemetrySampler(cfg).snapshot()
	elapsed := time.Since(start)
	if len(samples) != 2 || samples[0].ID != "a" || samples[1].ID != "b" {
		t.Fatalf("samples = %+v", samples)
	}
	if elapsed > 550*time.Millisecond {
		t.Errorf("agents polled sequentially: %v", elapsed)
	}
}

func TestTelemetryWSHandlerPushesSnapshots(t *testing.T) {
	cfg := &TelemetryConfig{IntervalMS: 500, Nodes: []telemetryNodeConfig{{
		ID: "agx32", Role: "peer", AgentURL: "http://127.0.0.1:1/sample",
	}}}
	server := httptest.NewServer(telemetryWSHandler(cfg, ""))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/ws/telemetry", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "bye")

	var samples []telemetrySample
	for i := 0; i < 2; i++ {
		_, payload, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("read snapshot %d: %v", i, err)
		}
		if err := json.Unmarshal(payload, &samples); err != nil {
			t.Fatalf("decode snapshot: %v", err)
		}
		if len(samples) != 1 || samples[0].ID != "agx32" {
			t.Fatalf("snapshot = %+v", samples)
		}
	}
}
