package main

import (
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

// GiteaConfig points the forge adapter at the admin API. The token is read from
// a root-only file at runtime so it never lives in the repo or in Home.
type GiteaConfig struct {
	APIURL     string `json:"apiUrl"`
	AdminToken string `json:"adminToken,omitempty"`
	TokenFile  string `json:"tokenFile,omitempty"`
	TeamIDs    []int  `json:"teamIds,omitempty"`
	// UserMap maps a cockpit username to an existing forge account, so the
	// owner's pre-SSO account keeps its repositories.
	UserMap map[string]string `json:"userMap,omitempty"`
}

// giteaUsername resolves the forge name for a cockpit user.
func (c *GiteaConfig) giteaUsername(username string) string {
	if c == nil {
		return username
	}
	if mapped, ok := c.UserMap[username]; ok && mapped != "" {
		return mapped
	}
	return username
}

func (c *GiteaConfig) token() string {
	if c == nil {
		return ""
	}
	if value := strings.TrimSpace(c.AdminToken); value != "" {
		return value
	}
	if value := strings.TrimSpace(os.Getenv("RLS_GITEA_ADMIN_TOKEN")); value != "" {
		return value
	}
	if path := strings.TrimSpace(c.TokenFile); path != "" {
		if data, err := os.ReadFile(path); err == nil {
			return strings.TrimSpace(string(data))
		}
	}
	return ""
}

type giteaClient struct {
	baseURL string
	token   string
	teamIDs []int
	userMap map[string]string
	http    *http.Client
}

func newGiteaClient(cfg *GiteaConfig) *giteaClient {
	if cfg == nil {
		return nil
	}
	base := strings.TrimRight(strings.TrimSpace(cfg.APIURL), "/")
	token := cfg.token()
	if base == "" || token == "" {
		return nil
	}
	return &giteaClient{
		baseURL: base,
		token:   token,
		teamIDs: cfg.TeamIDs,
		userMap: cfg.UserMap,
		http:    &http.Client{Timeout: 15 * time.Second},
	}
}

func (g *giteaClient) do(ctx context.Context, method, path string, body any) (int, []byte, error) {
	var reader io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, g.baseURL+path, reader)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "token "+g.token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := g.http.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

func giteaUserPath(username string) string {
	return "/api/v1/users/" + url.PathEscape(username)
}

func giteaAdminUserPath(username string) string {
	return "/api/v1/admin/users/" + url.PathEscape(username)
}

// ensureUser creates the forge account with the cockpit username and password,
// or adopts an existing one so a retry is safe.
func (g *giteaClient) forgeUsername(username string) string {
	if mapped, ok := g.userMap[username]; ok && mapped != "" {
		return mapped
	}
	return username
}

func (g *giteaClient) ensureUser(ctx context.Context, user authUser, password string) (string, error) {
	username := g.forgeUsername(user.Username)
	status, _, err := g.do(ctx, http.MethodGet, giteaUserPath(username), nil)
	if err != nil {
		return "", err
	}
	if status == http.StatusOK {
		if err := g.ensureTeams(ctx, username); err != nil {
			return username, err
		}
		return username, nil
	}
	if status != http.StatusNotFound {
		return "", fmt.Errorf("lookup returned %d", status)
	}

	email := strings.TrimSpace(user.Email)
	if email == "" {
		email = user.Username + "@users.real-life.dev"
	}
	payload := map[string]any{
		"username":             username,
		"email":                email,
		"password":             password,
		"must_change_password": false,
		"send_notify":          false,
		"source_id":            0,
		"login_name":           username,
	}
	status, data, err := g.do(ctx, http.MethodPost, "/api/v1/admin/users", payload)
	if err != nil {
		return "", err
	}
	if status != http.StatusCreated && status != http.StatusConflict {
		return "", fmt.Errorf("create returned %d: %s", status, strings.TrimSpace(string(data)))
	}
	if err := g.ensureTeams(ctx, username); err != nil {
		return username, err
	}
	return username, nil
}

func (g *giteaClient) ensureTeams(ctx context.Context, username string) error {
	for _, id := range g.teamIDs {
		path := fmt.Sprintf("/api/v1/teams/%d/members/%s", id, url.PathEscape(username))
		status, data, err := g.do(ctx, http.MethodPut, path, nil)
		if err != nil {
			return err
		}
		if status != http.StatusNoContent && status != http.StatusOK && status != http.StatusCreated {
			return fmt.Errorf("team %d returned %d: %s", id, status, strings.TrimSpace(string(data)))
		}
	}
	return nil
}

// setLoginAllowed maps cockpit disable/enable onto the forge account without
// destroying its repositories.
func (g *giteaClient) setLoginAllowed(ctx context.Context, username string, allow bool) error {
	username = g.forgeUsername(username)
	payload := map[string]any{
		"login_name":           username,
		"source_id":            0,
		"prohibit_login":       !allow,
		"must_change_password": false,
	}
	status, data, err := g.do(ctx, http.MethodPatch, giteaAdminUserPath(username), payload)
	if err != nil {
		return err
	}
	if status != http.StatusOK && status != http.StatusCreated && status != http.StatusNoContent {
		return fmt.Errorf("update returned %d: %s", status, strings.TrimSpace(string(data)))
	}
	return nil
}

func (g *giteaClient) setPassword(ctx context.Context, username, password string) error {
	username = g.forgeUsername(username)
	payload := map[string]any{
		"login_name":           username,
		"source_id":            0,
		"password":             password,
		"must_change_password": false,
	}
	status, data, err := g.do(ctx, http.MethodPatch, giteaAdminUserPath(username), payload)
	if err != nil {
		return err
	}
	if status != http.StatusOK && status != http.StatusCreated && status != http.StatusNoContent {
		return fmt.Errorf("password update returned %d: %s", status, strings.TrimSpace(string(data)))
	}
	return nil
}
