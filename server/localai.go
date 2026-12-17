package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// LocalAIConfig points the desktop Local AI adapter at an Ollama-compatible
// server. The browser never sees this address; it talks to /local-ai/* on the
// daemon, which keeps the upstream host-side and loopback-by-default.
type LocalAIConfig struct {
	BaseURL       string            `json:"baseUrl"`
	Model         string            `json:"model"`
	Models        map[string]string `json:"models"`
	Device        string            `json:"device"`
	Tools         bool              `json:"tools"`
	MaxToolRounds int               `json:"maxToolRounds"`
}

func parseLocalAIBaseURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("invalid localAi.baseUrl %q: %w", raw, err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return nil, fmt.Errorf("invalid localAi.baseUrl %q: scheme must be http or https", raw)
	}
	if parsed.Host == "" || parsed.User != nil {
		return nil, fmt.Errorf("invalid localAi.baseUrl %q: need a host and no credentials", raw)
	}
	return parsed, nil
}

// loadLocalAIConfig reads the optional localAi section. An empty baseUrl keeps
// the capability absent, so the desktop UI reports an honest unavailable state.
func loadLocalAIConfig(path string) (*LocalAIConfig, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var cfg struct {
		LocalAI LocalAIConfig `json:"localAi"`
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	parsed, err := parseLocalAIBaseURL(cfg.LocalAI.BaseURL)
	if err != nil || parsed == nil {
		return nil, err
	}
	cfg.LocalAI.BaseURL = strings.TrimRight(parsed.String(), "/")
	if cfg.LocalAI.Device == "" {
		cfg.LocalAI.Device = parsed.Hostname()
	}
	if cfg.LocalAI.Models == nil {
		cfg.LocalAI.Models = map[string]string{}
	}
	if cfg.LocalAI.MaxToolRounds <= 0 {
		cfg.LocalAI.MaxToolRounds = 2
	}
	return &cfg.LocalAI, nil
}

func (cfg *LocalAIConfig) resolveModel(modelID string) string {
	modelID = strings.TrimSpace(modelID)
	if mapped, ok := cfg.Models[modelID]; ok && mapped != "" {
		return mapped
	}
	if modelID != "" {
		return modelID
	}
	return cfg.Model
}

func localAIClient() *http.Client {
	return &http.Client{Timeout: 120 * time.Second}
}

func localAIJSON(ctx context.Context, client *http.Client, method, endpoint string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, reader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("local AI upstream responded %d", resp.StatusCode)
	}
	if out == nil || len(payload) == 0 {
		return nil
	}
	return json.Unmarshal(payload, out)
}

type localAIStatusResponse struct {
	OK            bool     `json:"ok"`
	Backend       string   `json:"backend"`
	Device        string   `json:"device"`
	LoadedModelID string   `json:"loadedModelId,omitempty"`
	Models        []string `json:"models,omitempty"`
	Tools         bool     `json:"tools"`
}

func localAIStatusHandler(cfg *LocalAIConfig, client *http.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		defer cancel()
		var tags struct {
			Models []struct {
				Name string `json:"name"`
			} `json:"models"`
		}
		if err := localAIJSON(ctx, client, http.MethodGet, cfg.BaseURL+"/api/tags", nil, &tags); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		names := make([]string, 0, len(tags.Models))
		for _, model := range tags.Models {
			if model.Name != "" {
				names = append(names, model.Name)
			}
		}
		writeJSON(w, http.StatusOK, localAIStatusResponse{
			OK:            true,
			Backend:       "ollama",
			Device:        cfg.Device,
			LoadedModelID: cfg.Model,
			Models:        names,
			Tools:         cfg.Tools,
		})
	}
}

type localAIChatRequest struct {
	ModelID string          `json:"modelId"`
	Text    string          `json:"text"`
	Context *ContextOptions `json:"context,omitempty"`
}

type localAIChatResponse struct {
	Text string `json:"text"`
}

func localAIChatHandler(cfg *LocalAIConfig, client *http.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request localAIChatRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&request); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
			return
		}
		if strings.TrimSpace(request.Text) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "text is required"})
			return
		}
		model := cfg.resolveModel(request.ModelID)
		if model == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "no model selected"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 110*time.Second)
		defer cancel()
		var upstream struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		}
		err := localAIJSON(ctx, client, http.MethodPost, cfg.BaseURL+"/api/chat", map[string]any{
			"model":    model,
			"messages": []map[string]string{{"role": "user", "content": request.Text}},
			"stream":   false,
		}, &upstream)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "local AI upstream unavailable: " + err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, localAIChatResponse{Text: upstream.Message.Content})
	}
}

// localAIChatStreamHandler proxies Ollama's NDJSON stream as Server-Sent
// Events so the browser can render reply chunks as they arrive.
func localAIToolDefinitions() []map[string]any {
	return []map[string]any{
		{
			"type": "function",
			"function": map[string]any{
				"name":        "list_repo_files",
				"description": "List files and directories in a configured repository directory.",
				"parameters": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"repo": map[string]any{"type": "string", "description": "Repository id"},
						"path": map[string]any{"type": "string", "description": "Repo-relative directory; empty for the root"},
					},
					"required": []string{"repo"},
				},
			},
		},
		{
			"type": "function",
			"function": map[string]any{
				"name":        "read_repo_file",
				"description": "Read a UTF-8 text file from a configured repository.",
				"parameters": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"repo": map[string]any{"type": "string", "description": "Repository id"},
						"path": map[string]any{"type": "string", "description": "Repo-relative file path"},
					},
					"required": []string{"repo", "path"},
				},
			},
		},
	}
}

func localAITool(repos []RepoConfig, name string, args map[string]any) string {
	repoID, _ := args["repo"].(string)
	rel, _ := args["path"].(string)
	switch name {
	case "list_repo_files":
		repo, ok := findRepo(repos, repoID)
		if !ok {
			return "error: unknown repo: " + repoID
		}
		nodes, _, err := readDirListing(repo.Root, rel, 200)
		if err != nil {
			return "error: " + err.Error()
		}
		lines := make([]string, 0, len(nodes))
		for _, node := range nodes {
			lines = append(lines, node.Type+" "+node.Path)
		}
		return strings.Join(lines, "\n")
	case "read_repo_file":
		abs, err := studioResolveFile(repos, repoID, rel)
		if err != nil {
			return "error: " + err.Error()
		}
		info, err := os.Stat(abs)
		if err != nil || !info.Mode().IsRegular() {
			return "error: file not found: " + rel
		}
		data, err := os.ReadFile(abs)
		if err != nil {
			return "error: " + err.Error()
		}
		if len(data) > 64*1024 {
			data = data[:64*1024]
		}
		return string(data)
	default:
		return "error: unknown tool: " + name
	}
}

type localAIToolCall struct {
	Function struct {
		Name      string          `json:"name"`
		Arguments json.RawMessage `json:"arguments"`
	} `json:"function"`
}

type localAIStreamResult struct {
	Content   string
	ToolCalls []localAIToolCall
}

// localAIStreamRound runs one Ollama chat round. `extraTools` are appended to the
// configured filesystem tools, so retrieval tools appear only when the turn asks
// for them.
func localAIStreamRound(
	ctx context.Context,
	client *http.Client,
	cfg *LocalAIConfig,
	model string,
	messages []any,
	extraTools []map[string]any,
	emit func(map[string]any) bool,
) (localAIStreamResult, error) {
	var result localAIStreamResult
	body := map[string]any{
		"model":    model,
		"messages": messages,
		"stream":   true,
	}
	var tools []map[string]any
	if cfg.Tools {
		tools = append(tools, localAIToolDefinitions()...)
	}
	tools = append(tools, extraTools...)
	if len(tools) > 0 {
		body["tools"] = tools
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return result, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.BaseURL+"/api/chat", bytes.NewReader(encoded))
	if err != nil {
		return result, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return result, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return result, fmt.Errorf("local AI upstream responded %d", resp.StatusCode)
	}
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 1<<20)
	for scanner.Scan() {
		var chunk struct {
			Message struct {
				Content   string            `json:"content"`
				ToolCalls []localAIToolCall `json:"tool_calls"`
			} `json:"message"`
			Done      bool `json:"done"`
			EvalCount int  `json:"eval_count"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &chunk); err != nil {
			continue
		}
		if chunk.Message.Content != "" {
			result.Content += chunk.Message.Content
			if !emit(map[string]any{"text": chunk.Message.Content}) {
				return result, nil
			}
		}
		result.ToolCalls = append(result.ToolCalls, chunk.Message.ToolCalls...)
		if chunk.Done {
			status := map[string]any{"status": "done"}
			if chunk.EvalCount > 0 {
				status["tokens"] = map[string]int{"output": chunk.EvalCount}
			}
			emit(status)
		}
	}
	return result, scanner.Err()
}

// localAIChatStreamHandler proxies Ollama's NDJSON stream as Server-Sent
// Events. With localAi.tools enabled it runs a bounded, read-only tool loop
// over the configured repos and streams tool/status frames with the text.
func localAIChatStreamHandler(cfg *LocalAIConfig, client *http.Client, repos []RepoConfig, search *contextSearchClient) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request localAIChatRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&request); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
			return
		}
		if strings.TrimSpace(request.Text) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "text is required"})
			return
		}
		model := cfg.resolveModel(request.ModelID)
		if model == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "no model selected"})
			return
		}
		flusher, ok := w.(http.Flusher)
		if !ok {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "streaming unsupported"})
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
		emit := func(value map[string]any) bool {
			payload, err := json.Marshal(value)
			if err != nil {
				return true
			}
			if _, err := fmt.Fprintf(w, "data: %s\n\n", payload); err != nil {
				return false
			}
			flusher.Flush()
			return true
		}
		ctx, cancel := context.WithTimeout(r.Context(), 180*time.Second)
		defer cancel()

		opts := normaliseContextOptions(request.Context)
		dual := opts.Fusion == fusionDual && opts.Rag != ragOff && opts.Cag != cagOff
		if dual && opts.Budget < dualWindowFloor {
			dual = false
			emit(map[string]any{"notice": map[string]string{
				"kind":   "fusion-degraded",
				"detail": "dual fusion needs room for three passes; using fused for this model window",
			}})
		}
		if opts.Fusion == fusionDual && !dual && (opts.Rag == ragOff || opts.Cag == cagOff) {
			emit(map[string]any{"notice": map[string]string{
				"kind":   "fusion-degraded",
				"detail": "dual fusion needs both RAG and CAG on; using fused",
			}})
		}

		// ---- layer 1: cached prefix -------------------------------------
		var prefix ContextPrefix
		if opts.Cag != cagOff {
			built, err := buildContextPrefix(repos, opts.Repo, opts.Cag, cagBudget(opts.Budget))
			if err != nil {
				emit(map[string]any{"notice": map[string]string{
					"kind":   "cache-unavailable",
					"detail": err.Error(),
				}})
			} else {
				prefix = built
				emit(map[string]any{"context": map[string]any{"cag": built}})
			}
		}

		// ---- layer 2: retrieved evidence --------------------------------
		var hits []ContextHit
		var evidence string
		prefetch := opts.Rag == ragPrefetch || opts.Rag == ragHybrid
		if prefetch && search != nil {
			found, err := search.Search(ctx, request.Text, opts.Limit, true)
			switch {
			case err != nil:
				emit(map[string]any{"notice": map[string]string{
					"kind":   "retrieval-unavailable",
					"detail": err.Error(),
				}})
				if opts.Repo != "" && containsValue(opts.Sources, "repo") {
					evidence = searchRepo(repos, opts.Repo, request.Text, opts.Limit)
				}
			default:
				hits = found
				evidence = formatHits(found, evidenceChars(opts.Budget))
				emit(map[string]any{"context": map[string]any{"rag": found}})
			}
		}

		extraTools := searchToolDefinitions(opts.Sources)
		if opts.Rag == ragOff {
			extraTools = nil
		}

		// ---- pass A/B/C: dual fusion ------------------------------------
		if dual {
			emit(map[string]any{"status": "cache"})
			draftA, err := localAIComplete(ctx, client, cfg, model, []any{
				map[string]string{"role": "system", "content": prefix.Text + "\n\n" + protocolCagOnly},
				map[string]string{"role": "user", "content": request.Text},
			})
			if err != nil {
				emit(map[string]any{"status": "error", "error": err.Error()})
				return
			}
			emit(map[string]any{"status": "search"})
			draftB, err := localAIComplete(ctx, client, cfg, model, []any{
				map[string]string{"role": "system", "content": protocolRagOnly},
				map[string]string{"role": "user", "content": request.Text + "\n\n" + ragBlock(evidence)},
			})
			if err != nil {
				emit(map[string]any{"status": "error", "error": err.Error()})
				return
			}
			emit(map[string]any{"status": "merge"})
			emit(map[string]any{"drafts": map[string]string{"cag": draftA, "rag": draftB}})
			messages := []any{
				map[string]string{"role": "system", "content": protocolFull},
				map[string]string{"role": "user", "content": mergePrompt(
					request.Text,
					draftA,
					draftB,
					strings.Join(prefix.Files, ", "),
					citationList(hits),
				)},
			}
			result, err := localAIStreamRound(ctx, client, cfg, model, messages, nil, emit)
			if err != nil {
				emit(map[string]any{"status": "error", "error": err.Error()})
				return
			}
			_ = result
			emit(map[string]any{"status": "complete"})
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			flusher.Flush()
			return
		}

		// ---- single pass: fused / evidence ------------------------------
		emit(map[string]any{"status": "generating"})
		messages := make([]any, 0, 3)
		system := strings.TrimSpace(prefix.Text)
		protocol := protocolFull
		if opts.Rag == ragOff && opts.Cag != cagOff {
			protocol = protocolCagOnly
		}
		if opts.Cag == cagOff && opts.Rag != ragOff {
			protocol = protocolRagOnly
		}
		if opts.Rag == ragOff && opts.Cag == cagOff {
			// Both layers off is the pre-retrieval behaviour: no system prompt
			// at all, so an untouched chat sends exactly what it always did.
			protocol = ""
		}
		if system != "" {
			system += "\n\n"
		}
		system += protocol
		if strings.TrimSpace(system) != "" {
			messages = append(messages, map[string]string{"role": "system", "content": system})
		}
		user := request.Text
		if evidence != "" {
			user += "\n\n" + ragBlock(evidence)
		}
		messages = append(messages, map[string]string{"role": "user", "content": user})

		rounds := 0
		for {
			result, err := localAIStreamRound(ctx, client, cfg, model, messages, extraTools, emit)
			if err != nil {
				emit(map[string]any{"status": "error", "error": err.Error()})
				break
			}
			if len(result.ToolCalls) == 0 {
				break
			}
			calls := make([]map[string]any, 0, len(result.ToolCalls))
			for _, call := range result.ToolCalls {
				calls = append(calls, map[string]any{
					"type": "function",
					"function": map[string]any{
						"name": call.Function.Name, "arguments": call.Function.Arguments,
					},
				})
			}
			messages = append(messages, map[string]any{
				"role": "assistant", "content": result.Content, "tool_calls": calls,
			})
			for _, call := range result.ToolCalls {
				var args map[string]any
				_ = json.Unmarshal(call.Function.Arguments, &args)
				output := localAITool(repos, call.Function.Name, args)
				if isContextTool(call.Function.Name) {
					output = localAIContextTool(ctx, search, repos, call.Function.Name, args)
				}
				emit(map[string]any{"tool": map[string]any{
					"name": call.Function.Name, "input": args, "output": output,
				}})
				messages = append(messages, map[string]any{
					"role": "tool", "content": output, "tool_name": call.Function.Name,
				})
			}
			rounds++
			if rounds >= cfg.MaxToolRounds+1 {
				break
			}
		}
		emit(map[string]any{"status": "complete"})
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		flusher.Flush()
	}
}

func isContextTool(name string) bool {
	return name == "search_knowledge_base" || name == "search_repo"
}

// localAIContextTool dispatches the retrieval tools. Both degrade to a literal
// repo scan so a turn stays useful when the bridge is down.
func localAIContextTool(ctx context.Context, search *contextSearchClient, repos []RepoConfig, name string, args map[string]any) string {
	query, _ := args["query"].(string)
	query = strings.TrimSpace(query)
	if query == "" {
		return "error: empty query"
	}
	repoID, _ := args["repo"].(string)
	limit := 8
	if raw, ok := args["limit"].(float64); ok && raw > 0 {
		limit = int(raw)
	}
	if limit > 20 {
		limit = 20
	}
	if name == "search_repo" {
		return searchRepo(repos, repoID, query, limit)
	}
	if search == nil {
		if repoID != "" {
			return searchRepo(repos, repoID, query, limit)
		}
		return "error: retrieval is not configured"
	}
	hits, err := search.Search(ctx, query, limit, true)
	if err != nil {
		if repoID != "" {
			return searchRepo(repos, repoID, query, limit)
		}
		return "error: " + err.Error()
	}
	if len(hits) == 0 {
		return "no matches for " + query
	}
	return formatHits(hits, 4000)
}

// localAIComplete is a non-streaming round, used for the two dual-fusion drafts
// which must not appear in the visible answer stream.
func localAIComplete(ctx context.Context, client *http.Client, cfg *LocalAIConfig, model string, messages []any) (string, error) {
	var upstream struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	}
	if err := localAIJSON(ctx, client, http.MethodPost, cfg.BaseURL+"/api/chat", map[string]any{
		"model":    model,
		"messages": messages,
		"stream":   false,
	}, &upstream); err != nil {
		return "", err
	}
	return strings.TrimSpace(upstream.Message.Content), nil
}

// cagBudget gives the cached prefix most of the window: it is the layer the
// model may answer from without a search.
func cagBudget(total int) int {
	if total <= 0 {
		total = defaultContextBudget
	}
	return total * 55 / 100
}

func evidenceChars(totalTokens int) int {
	if totalTokens <= 0 {
		totalTokens = defaultContextBudget
	}
	return totalTokens * 35 / 100 * 3
}

func citationList(hits []ContextHit) string {
	if len(hits) == 0 {
		return "(none)"
	}
	lines := make([]string, 0, len(hits))
	for _, hit := range hits {
		lines = append(lines, hit.Citation())
	}
	return strings.Join(lines, "\n")
}

func localAIModelRequest(r *http.Request) (string, error) {
	var request struct {
		ModelID string `json:"modelId"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&request); err != nil {
		return "", fmt.Errorf("invalid JSON body")
	}
	if strings.TrimSpace(request.ModelID) == "" {
		return "", fmt.Errorf("modelId is required")
	}
	return request.ModelID, nil
}

func localAIDownloadHandler(cfg *LocalAIConfig, client *http.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		modelID, err := localAIModelRequest(r)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 110*time.Second)
		defer cancel()
		if err := localAIJSON(ctx, client, http.MethodPost, cfg.BaseURL+"/api/pull", map[string]any{
			"name": cfg.resolveModel(modelID), "stream": false,
		}, nil); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "local AI pull failed: " + err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func localAILoadHandler(cfg *LocalAIConfig, client *http.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		modelID, err := localAIModelRequest(r)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 110*time.Second)
		defer cancel()
		if err := localAIJSON(ctx, client, http.MethodPost, cfg.BaseURL+"/api/generate", map[string]any{
			"model": cfg.resolveModel(modelID), "prompt": "", "stream": false,
		}, nil); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "local AI load failed: " + err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func localAIDeleteHandler(cfg *LocalAIConfig, client *http.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		modelID := r.PathValue("modelId")
		if strings.TrimSpace(modelID) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "modelId is required"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		if err := localAIJSON(ctx, client, http.MethodDelete, cfg.BaseURL+"/api/delete", map[string]any{
			"name": cfg.resolveModel(modelID),
		}, nil); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "local AI delete failed: " + err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func localAISelfTestHandler(cfg *LocalAIConfig, client *http.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		modelID, err := localAIModelRequest(r)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 110*time.Second)
		defer cancel()
		var upstream struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		}
		if err := localAIJSON(ctx, client, http.MethodPost, cfg.BaseURL+"/api/chat", map[string]any{
			"model":    cfg.resolveModel(modelID),
			"messages": []map[string]string{{"role": "user", "content": "Reply with exactly OK."}},
			"stream":   false,
		}, &upstream); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "local AI self-test failed: " + err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, localAIChatResponse{Text: upstream.Message.Content})
	}
}
