package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// F07 aggregates cluster metrics on the daemon and pushes a snapshot over
// WS /ws/telemetry. Node agents are config-driven; a node with no agent URL is
// sampled from the daemon host's own /proc, so the endpoint is useful without
// any external collector.
const (
	telemetryDefaultInterval = 1500 * time.Millisecond
	telemetryMinInterval     = 500 * time.Millisecond
	telemetryMaxInterval     = 5000 * time.Millisecond
	telemetryAgentTimeout    = 800 * time.Millisecond
	telemetryMaxProcesses    = 8
	telemetryMaxCores        = 64
	telemetryThrottleDefault = 90
)

type telemetryNodeConfig struct {
	ID        string `json:"id"`
	Role      string `json:"role"`
	VRAM      string `json:"vram"`
	AgentURL  string `json:"agentUrl"`
	Local     bool   `json:"local"`     // this node is sampled from the daemon host
	ThrottleC int    `json:"throttleC"` // degrees C; zero uses telemetryThrottleDefault
}

type TelemetryConfig struct {
	IntervalMS int                   `json:"intervalMs"`
	Nodes      []telemetryNodeConfig `json:"nodes"`
}

type telemetryProcess struct {
	Name   string `json:"name"`
	PID    int    `json:"pid"`
	GpuMem string `json:"gpuMem,omitempty"`
}

type telemetrySample struct {
	ID        string             `json:"id"`
	CPU       int                `json:"cpu"`
	GPU       int                `json:"gpu"`
	Mem       int                `json:"mem"`
	VRAM      string             `json:"vram"`
	Temp      int                `json:"temp"`
	Role      string             `json:"role"`
	Cores     []int              `json:"cores,omitempty"`
	Processes []telemetryProcess `json:"processes,omitempty"`
	Throttled bool               `json:"throttled,omitempty"`
	Stale     bool               `json:"stale,omitempty"`
}

func telemetryNodes(cfg *TelemetryConfig) []telemetryNodeConfig {
	if cfg == nil {
		return nil
	}
	return cfg.Nodes
}

func (cfg *TelemetryConfig) interval() time.Duration {
	if cfg == nil || cfg.IntervalMS <= 0 {
		return telemetryDefaultInterval
	}
	d := time.Duration(cfg.IntervalMS) * time.Millisecond
	if d < telemetryMinInterval {
		return telemetryMinInterval
	}
	if d > telemetryMaxInterval {
		return telemetryMaxInterval
	}
	return d
}

// parseTelemetryAgent allows an http(s) agent endpoint from daemon-side config.
// Unlike the browser-facing upstreams, agents may live on other cluster hosts;
// the config file is trusted and the endpoint is never exposed to the browser.
func parseTelemetryAgent(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("invalid telemetry agent %q: %w", raw, err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return nil, fmt.Errorf("telemetry agent %q must use http or https", raw)
	}
	if parsed.Host == "" || parsed.User != nil {
		return nil, fmt.Errorf("telemetry agent %q needs a host and no credentials", raw)
	}
	return parsed, nil
}

// loadTelemetryConfig reads only the telemetry section. A missing section or
// empty node list leaves the capability absent and the browser on its mock.
func loadTelemetryConfig(path string) (*TelemetryConfig, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var raw struct {
		Telemetry TelemetryConfig `json:"telemetry"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	cfg := raw.Telemetry
	if len(cfg.Nodes) == 0 {
		return nil, nil
	}
	seen := map[string]bool{}
	for i := range cfg.Nodes {
		node := &cfg.Nodes[i]
		node.ID = strings.TrimSpace(node.ID)
		if node.ID == "" || seen[node.ID] {
			return nil, fmt.Errorf("telemetry node %d has an empty or duplicate id", i)
		}
		seen[node.ID] = true
		if node.Role == "" {
			node.Role = node.ID
		}
		if node.VRAM == "" {
			node.VRAM = "n/a"
		}
		if node.AgentURL != "" {
			if _, err := parseTelemetryAgent(node.AgentURL); err != nil {
				return nil, err
			}
		} else if !node.Local {
			return nil, fmt.Errorf("telemetry node %q needs agentUrl or local=true", node.ID)
		}
	}
	return &cfg, nil
}

type cpuCounter struct {
	total uint64
	idle  uint64
}

type telemetrySampler struct {
	mu       sync.Mutex
	agents   []telemetryNodeConfig
	client   *http.Client
	procStat string
	procMem  string
	procRoot string
	sysRoot  string
	prev     cpuCounter
	prevCore map[int]cpuCounter
	last     map[string]telemetrySample
}

func newTelemetrySampler(cfg *TelemetryConfig) *telemetrySampler {
	return &telemetrySampler{
		agents:   cfg.Nodes,
		client:   &http.Client{Timeout: telemetryAgentTimeout},
		procStat: "/proc/stat",
		procMem:  "/proc/meminfo",
		procRoot: "/proc",
		sysRoot:  "/sys",
		prevCore: map[int]cpuCounter{},
		last:     map[string]telemetrySample{},
	}
}

// snapshot polls nodes concurrently so one hanging agent cannot delay the
// whole feed past the browser's stale threshold. Node order is preserved.
func (s *telemetrySampler) snapshot() []telemetrySample {
	samples := make([]telemetrySample, len(s.agents))
	var wg sync.WaitGroup
	for i, node := range s.agents {
		wg.Add(1)
		go func(i int, node telemetryNodeConfig) {
			defer wg.Done()
			if node.AgentURL != "" {
				samples[i] = s.sampleAgent(node)
			} else {
				samples[i] = s.sampleLocal(node)
			}
		}(i, node)
	}
	wg.Wait()

	s.mu.Lock()
	defer s.mu.Unlock()
	for i, sample := range samples {
		s.last[s.agents[i].ID] = sample
	}
	return samples
}

func (s *telemetrySampler) sampleAgent(node telemetryNodeConfig) telemetrySample {
	var sample telemetrySample
	response, err := s.client.Get(node.AgentURL)
	if err != nil {
		return s.staleSample(node)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return s.staleSample(node)
	}
	if err := json.NewDecoder(response.Body).Decode(&sample); err != nil {
		return s.staleSample(node)
	}
	sample.ID = node.ID
	if sample.Role == "" {
		sample.Role = node.Role
	}
	if sample.VRAM == "" {
		sample.VRAM = node.VRAM
	}
	sample.Stale = false
	if len(sample.Cores) > telemetryMaxCores {
		sample.Cores = sample.Cores[:telemetryMaxCores]
	}
	if len(sample.Processes) > telemetryMaxProcesses {
		sample.Processes = sample.Processes[:telemetryMaxProcesses]
	}
	return sample
}

func (s *telemetrySampler) staleSample(node telemetryNodeConfig) telemetrySample {
	s.mu.Lock()
	defer s.mu.Unlock()
	if previous, ok := s.last[node.ID]; ok {
		previous.Stale = true
		return previous
	}
	return telemetrySample{
		ID: node.ID, Role: node.Role, VRAM: node.VRAM, Stale: true,
		Cores: []int{}, Processes: []telemetryProcess{},
	}
}

// parseProcStat returns the aggregate and per-core (user, idle) counters.
func parseProcStat(data string) (cpuCounter, map[int]cpuCounter) {
	total := cpuCounter{}
	cores := map[int]cpuCounter{}
	for _, line := range strings.Split(data, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || !strings.HasPrefix(fields[0], "cpu") {
			continue
		}
		values := make([]uint64, 0, len(fields)-1)
		valid := true
		for _, field := range fields[1:] {
			value, err := strconv.ParseUint(field, 10, 64)
			if err != nil {
				valid = false
				break
			}
			values = append(values, value)
		}
		if !valid || len(values) < 4 {
			continue
		}
		var sum, idle uint64
		for _, value := range values {
			sum += value
		}
		idle = values[3]
		if len(values) > 4 {
			idle += values[4] // iowait counts as idle
		}
		counter := cpuCounter{total: sum, idle: idle}
		if fields[0] == "cpu" {
			total = counter
			continue
		}
		index, err := strconv.Atoi(strings.TrimPrefix(fields[0], "cpu"))
		if err == nil {
			cores[index] = counter
		}
	}
	return total, cores
}

func percentDelta(now, previous cpuCounter) int {
	if now.total <= previous.total {
		return 0
	}
	busy := (now.total - previous.total) - (now.idle - previous.idle)
	return clampPercent(int(busy * 100 / (now.total - previous.total)))
}

func clampPercent(value int) int {
	if value < 0 {
		return 0
	}
	if value > 100 {
		return 100
	}
	return value
}

// parseMemInfo reads MemTotal/MemAvailable in kB and returns used percent.
func parseMemInfo(data string) int {
	var total, available uint64
	for _, line := range strings.Split(data, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		value, err := strconv.ParseUint(fields[1], 10, 64)
		if err != nil {
			continue
		}
		switch fields[0] {
		case "MemTotal:":
			total = value
		case "MemAvailable:":
			available = value
		}
	}
	if total == 0 || available > total {
		return 0
	}
	return clampPercent(int((total - available) * 100 / total))
}

func (s *telemetrySampler) sampleLocal(node telemetryNodeConfig) telemetrySample {
	// staleSample takes the lock, so do not hold it across this call.
	sample := s.staleSample(node)
	sample.Stale = false
	sample.Cores = nil // rebuild from current deltas, never append to last snapshot
	if data, err := os.ReadFile(s.procStat); err == nil {
		total, cores := parseProcStat(string(data))
		current := cpuCounter{total: total.total, idle: total.idle}
		s.mu.Lock()
		sample.CPU = percentDelta(current, s.prev)
		s.prev = current
		// Sort core indexes, not loads: C0..Cn must keep their identity.
		indexes := make([]int, 0, len(cores))
		for index := range cores {
			indexes = append(indexes, index)
		}
		sort.Ints(indexes)
		for _, index := range indexes {
			counter := cores[index]
			sample.Cores = append(sample.Cores, percentDelta(counter, s.prevCore[index]))
			s.prevCore[index] = counter
		}
		s.mu.Unlock()
	}
	if data, err := os.ReadFile(s.procMem); err == nil {
		sample.Mem = parseMemInfo(string(data))
	}
	sample.Processes = s.readProcesses()
	if data, err := os.ReadFile(filepath.Join(s.sysRoot, "class", "thermal", "thermal_zone0", "temp")); err == nil {
		if temp, err := strconv.Atoi(strings.TrimSpace(string(data))); err == nil {
			sample.Temp = temp / 1000
			threshold := node.ThrottleC
			if threshold <= 0 {
				threshold = telemetryThrottleDefault
			}
			sample.Throttled = sample.Temp >= threshold
		}
	}
	return sample
}

// readProcesses is deliberately cheap: one comm read per pid, capped to the
// highest pids. Agents with DCGM/NVML provide richer GPU memory details.
func (s *telemetrySampler) readProcesses() []telemetryProcess {
	entries, err := os.ReadDir(s.procRoot)
	if err != nil {
		return []telemetryProcess{}
	}
	pids := []int{}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		if pid, err := strconv.Atoi(entry.Name()); err == nil && pid > 0 {
			pids = append(pids, pid)
		}
	}
	sort.Ints(pids)
	processes := []telemetryProcess{}
	for i := len(pids) - 1; i >= 0 && len(processes) < telemetryMaxProcesses; i-- {
		data, err := os.ReadFile(filepath.Join(s.procRoot, strconv.Itoa(pids[i]), "comm"))
		if err != nil {
			continue
		}
		processes = append(processes, telemetryProcess{
			Name: strings.TrimSpace(string(data)), PID: pids[i],
		})
	}
	return processes
}

func telemetryWSHandler(cfg *TelemetryConfig, trustedOrigin string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !wsOriginAllowed(r, trustedOrigin) {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		conn, err := websocket.Accept(w, r, wsAcceptOptions(r, trustedOrigin))
		if err != nil {
			return
		}
		defer conn.Close(websocket.StatusNormalClosure, "bye")

		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		go func() {
			for {
				if _, _, err := conn.Read(ctx); err != nil {
					cancel()
					return
				}
			}
		}()

		sampler := newTelemetrySampler(cfg)
		write := func() bool {
			writeCtx, done := context.WithTimeout(ctx, 2*time.Second)
			defer done()
			payload, err := json.Marshal(sampler.snapshot())
			if err != nil {
				return false
			}
			return conn.Write(writeCtx, websocket.MessageText, payload) == nil
		}
		if !write() {
			return
		}
		ticker := time.NewTicker(cfg.interval())
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				if !write() {
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}
}
