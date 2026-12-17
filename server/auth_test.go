package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testAuthConfig(t *testing.T) *AuthConfig {
	t.Helper()
	root := t.TempDir()
	return &AuthConfig{
		Mode:               authModeLocal,
		DBPath:             filepath.Join(root, "auth.db"),
		UsersRoot:          filepath.Join(root, "users"),
		TemplateRoot:       filepath.Join(root, "template"),
		AdminWorkspaceRoot: filepath.Join(root, "admin"),
		CookieSecure:       false,
		TrustedOrigin:      "http://127.0.0.1:9999",
		SessionTTLHours:    1,
	}
}

func writeTemplateFixture(t *testing.T, root string) {
	t.Helper()
	dirs := []string{
		"00_System", "01_Inbox", "02_Daily", "03_Sources", "04_Evergreen",
		"05_Knowledge", "06_Projects", "07_Archives", ".opencode", "scripts", ".githooks", "docs",
	}
	for _, dir := range dirs {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	files := map[string]string{
		"00_System/AGENTS.md":      "# Template\n",
		"00_System/CONTEXT.md":     "# Context\n",
		"02_Daily/PLAN.md":         "current: done\n",
		"02_Daily/hot.md":          "# Hot\n",
		"05_Knowledge/MEMORY.md":   "# Memory\n",
		"05_Knowledge/GLOSSARY.md": "# Glossary\n",
		".opencode/opencode.jsonc": `{"$schema":"https://opencode.ai/config.json","skills":{"paths":["./.opencode/skills"]}}` + "\n",
		".githooks/pre-push":       "#!/bin/sh\nexit 0\n",
		"scripts/check.sh":         "#!/bin/sh\nexit 0\n",
	}
	for rel, content := range files {
		path := filepath.Join(root, rel)
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(filepath.Join(root, "scripts", "check.sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("00_System/AGENTS.md", filepath.Join(root, "AGENTS.md")); err != nil {
		t.Fatal(err)
	}
}

func TestPasswordHashAndVerify(t *testing.T) {
	hash, err := hashPassword("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	if !verifyPassword(hash, "correct horse battery staple") {
		t.Fatal("correct password rejected")
	}
	if verifyPassword(hash, "wrong password") {
		t.Fatal("wrong password accepted")
	}
}

func TestSessionLifecycle(t *testing.T) {
	cfg := testAuthConfig(t)
	store, err := openAuthStore(cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	user := authUser{Username: "alice", DisplayName: "Alice", Role: roleUser, Status: statusActive, WorkspaceRoot: "/tmp/alice"}
	if err := store.createUser(context.Background(), user, "password12345"); err != nil {
		t.Fatal(err)
	}
	created, err := store.getUserByUsername(context.Background(), "alice")
	if err != nil {
		t.Fatal(err)
	}
	token, csrf, err := store.createSession(context.Background(), created.ID, time.Minute, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}
	if token == "" || csrf == "" {
		t.Fatal("empty session tokens")
	}
	got, err := store.sessionUser(context.Background(), token)
	if err != nil || got.ID != created.ID {
		t.Fatalf("session user = %+v, %v", got, err)
	}
	store.deleteSession(context.Background(), token)
	if _, err := store.sessionUser(context.Background(), token); err == nil {
		t.Fatal("deleted session still valid")
	}
}

func loginCookies(t *testing.T, svc *authService, username, password string) (*http.Cookie, *http.Cookie) {
	t.Helper()
	body := `{"username":"` + username + `","password":"` + password + `"}`
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	svc.loginHandler(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("login status = %d: %s", rec.Code, rec.Body.String())
	}
	var session, csrf *http.Cookie
	for _, cookie := range rec.Result().Cookies() {
		switch cookie.Name {
		case sessionCookie:
			session = cookie
		case csrfCookie:
			csrf = cookie
		}
	}
	if session == nil || csrf == nil {
		t.Fatal("login did not set session and csrf cookies")
	}
	return session, csrf
}

func TestAuthMiddlewareAndCSRF(t *testing.T) {
	cfg := testAuthConfig(t)
	svc, err := newAuthService(cfg, []RepoConfig{{ID: "home", Label: "Admin Home", Root: cfg.AdminWorkspaceRoot}})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.close()
	if err := svc.store.createUser(context.Background(), authUser{
		Username: "admin", DisplayName: "Admin", Role: roleAdmin, Status: statusActive, WorkspaceRoot: cfg.AdminWorkspaceRoot,
		MustChangePassword: true,
	}, "password12345"); err != nil {
		t.Fatal(err)
	}
	session, csrf := loginCookies(t, svc, "admin", "password12345")

	me := svc.protect(http.HandlerFunc(svc.meHandler))
	req := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	req.AddCookie(session)
	rec := httptest.NewRecorder()
	me.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("me status = %d", rec.Code)
	}

	protected := svc.protect(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	change := svc.protect(http.HandlerFunc(svc.changePasswordHandler))
	req = httptest.NewRequest(http.MethodGet, "/api/repos", nil)
	req.AddCookie(session)
	rec = httptest.NewRecorder()
	protected.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("must-change guard status = %d, want 403", rec.Code)
	}

	req = httptest.NewRequest(http.MethodPost, "/api/auth/password", strings.NewReader(`{"currentPassword":"password12345","newPassword":"newpassword12345"}`))
	req.AddCookie(session)
	rec = httptest.NewRecorder()
	change.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("missing CSRF status = %d, want 403", rec.Code)
	}

	req = httptest.NewRequest(http.MethodPost, "/api/auth/password", strings.NewReader(`{"currentPassword":"password12345","newPassword":"newpassword12345"}`))
	req.AddCookie(session)
	req.AddCookie(csrf)
	req.Header.Set(csrfHeader, csrf.Value)
	rec = httptest.NewRecorder()
	change.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("password change status = %d: %s", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/api/repos", nil)
	req.AddCookie(session)
	rec = httptest.NewRecorder()
	protected.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("post-change guard status = %d, want 200: %s", rec.Code, rec.Body.String())
	}
}

func TestOpenCodeUIGateRequiresAdminSession(t *testing.T) {
	cfg := testAuthConfig(t)
	svc, err := newAuthService(cfg, []RepoConfig{{ID: "home", Label: "Admin Home", Root: cfg.AdminWorkspaceRoot}})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.close()
	if err := svc.store.createUser(context.Background(), authUser{
		Username: "admin", DisplayName: "Admin", Role: roleAdmin, Status: statusActive, WorkspaceRoot: cfg.AdminWorkspaceRoot,
	}, "password12345"); err != nil {
		t.Fatal(err)
	}
	if err := svc.store.createUser(context.Background(), authUser{
		Username: "bob", DisplayName: "Bob", Role: roleUser, Status: statusActive, WorkspaceRoot: filepath.Join(cfg.UsersRoot, "bob", "home"),
	}, "password12345"); err != nil {
		t.Fatal(err)
	}
	if err := svc.store.createUser(context.Background(), authUser{
		Username: "newadmin", DisplayName: "New Admin", Role: roleAdmin, Status: statusActive, WorkspaceRoot: cfg.AdminWorkspaceRoot,
		MustChangePassword: true,
	}, "password12345"); err != nil {
		t.Fatal(err)
	}

	reached := ""
	handler := svc.sessionGate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := userFromRequest(r)
		if !ok {
			t.Error("gate reached handler without a user")
		}
		reached = user.Username
		w.WriteHeader(http.StatusOK)
	}), serviceOpenCode)

	// No session: 401, and crucially no browser challenge header.
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous status = %d, want 401", rec.Code)
	}
	if got := rec.Header().Get("WWW-Authenticate"); got != "" {
		t.Fatalf("gate issued a browser challenge: %q", got)
	}

	// A regular user reaches their own instance; the resolver picks it.
	userSession, _ := loginCookies(t, svc, "bob", "password12345")
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.AddCookie(userSession)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("regular user status = %d, want 200", rec.Code)
	}
	if reached != "bob" {
		t.Fatalf("gate user = %q, want bob", reached)
	}
	reached = ""

	// A flag of none is an explicit denial.
	if err := svc.setServicePermission(context.Background(), authUser{ID: userIDOf(t, svc, "bob"), Username: "bob", Role: roleUser}, serviceOpenCode, permissionNone); err != nil {
		t.Fatal(err)
	}
	req = httptest.NewRequest(http.MethodGet, "/", nil)
	req.AddCookie(userSession)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("opencode=none status = %d, want 403", rec.Code)
	}
	if reached != "" {
		t.Fatalf("gate let %q through with opencode=none", reached)
	}
	if err := svc.setServicePermission(context.Background(), authUser{ID: userIDOf(t, svc, "bob"), Username: "bob", Role: roleUser}, serviceOpenCode, permissionOwn); err != nil {
		t.Fatal(err)
	}

	// A first-login admin who must change the password is held at the form.
	pendingSession, _ := loginCookies(t, svc, "newadmin", "password12345")
	req = httptest.NewRequest(http.MethodGet, "/", nil)
	req.AddCookie(pendingSession)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("must-change admin status = %d, want 403", rec.Code)
	}
	if reached != "" {
		t.Fatalf("gate let a must-change admin through")
	}

	// The admin session from the cockpit opens the UI proxy.
	adminSession, _ := loginCookies(t, svc, "admin", "password12345")
	req = httptest.NewRequest(http.MethodGet, "/", nil)
	req.AddCookie(adminSession)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("admin status = %d: %s", rec.Code, rec.Body.String())
	}
	if reached != "admin" {
		t.Fatalf("gate user = %q, want admin", reached)
	}
}

func TestAdminCreatesUserAndProvisionsHome(t *testing.T) {
	cfg := testAuthConfig(t)
	writeTemplateFixture(t, cfg.TemplateRoot)
	svc, err := newAuthService(cfg, []RepoConfig{{ID: "home", Label: "Admin Home", Root: cfg.AdminWorkspaceRoot}})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.close()
	if err := svc.store.createUser(context.Background(), authUser{
		Username: "admin", DisplayName: "Admin", Role: roleAdmin, Status: statusActive, WorkspaceRoot: cfg.AdminWorkspaceRoot,
	}, "password12345"); err != nil {
		t.Fatal(err)
	}
	session, csrf := loginCookies(t, svc, "admin", "password12345")

	body := `{"username":"bob","displayName":"Bob","email":"bob@example.test"}`
	req := httptest.NewRequest(http.MethodPost, "/api/admin/users", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(session)
	req.AddCookie(csrf)
	req.Header.Set(csrfHeader, csrf.Value)
	rec := httptest.NewRecorder()
	svc.protect(svc.adminOnly(http.HandlerFunc(svc.adminUsersHandler))).ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create user status = %d: %s", rec.Code, rec.Body.String())
	}
	var created struct {
		TemporaryPassword string `json:"temporaryPassword"`
		User              struct {
			Username string `json:"username"`
		} `json:"user"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.User.Username != "bob" || len(created.TemporaryPassword) < 12 {
		t.Fatalf("create response missing one-time password: %+v", created)
	}

	user, err := svc.store.getUserByUsername(context.Background(), "bob")
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(cfg.UsersRoot, "bob", "home")
	if user.WorkspaceRoot != home {
		t.Fatalf("workspace = %q, want %q", user.WorkspaceRoot, home)
	}
	if _, err := os.Stat(filepath.Join(home, "00_System", "AGENTS.md")); err != nil {
		t.Fatal(err)
	}
	if agents, err := os.ReadFile(filepath.Join(home, "00_System", "AGENTS.md")); err != nil || !strings.Contains(string(agents), "Bob's Home") || strings.Contains(string(agents), "%!") {
		t.Fatalf("provisioned AGENTS.md is not personalized: %v %q", err, string(agents))
	}
	if _, err := os.Stat(filepath.Join(home, ".githooks", "pre-push")); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("git", "-C", home, "status", "--porcelain").Output(); err != nil || strings.TrimSpace(string(out)) != "" {
		t.Fatalf("provisioned Home is not clean: %v %q", err, string(out))
	}
	if out, err := exec.Command("git", "-C", home, "log", "-1", "--format=%s").Output(); err != nil || !strings.Contains(string(out), "Bob") {
		t.Fatalf("initial commit missing: %v %q", err, string(out))
	}
}

func TestReposForRequestScopesRegularUsers(t *testing.T) {
	cfg := testAuthConfig(t)
	svc, err := newAuthService(cfg, []RepoConfig{{ID: "home", Label: "Admin Home", Root: cfg.AdminWorkspaceRoot}})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.close()
	admin := authUser{ID: "u-admin", Role: roleAdmin, WorkspaceRoot: cfg.AdminWorkspaceRoot}
	req := httptest.NewRequest(http.MethodGet, "/api/repos", nil)
	req = req.WithContext(context.WithValue(req.Context(), authContextKey{}, admin))
	if repos := svc.reposForRequest(req); len(repos) != 1 || repos[0].ID != "home" {
		t.Fatalf("admin repos = %+v", repos)
	}
	user := authUser{ID: "u-bob", Role: roleUser, DisplayName: "Bob", WorkspaceRoot: filepath.Join(cfg.UsersRoot, "bob", "home")}
	req = httptest.NewRequest(http.MethodGet, "/api/repos", nil)
	req = req.WithContext(context.WithValue(req.Context(), authContextKey{}, user))
	repos := svc.reposForRequest(req)
	if len(repos) != 1 || repos[0].Root != user.WorkspaceRoot {
		t.Fatalf("user repos = %+v", repos)
	}
}

// A framed navigation without a cockpit session must explain the gate instead
// of dumping JSON into the iframe, and must never prompt for credentials: the
// /ui form login stays the only login. Asset and API calls keep JSON.
func TestOpenCodeUIGateExplainsRejectedNavigations(t *testing.T) {
	cfg := testAuthConfig(t)
	svc, err := newAuthService(cfg, []RepoConfig{{ID: "home", Label: "Admin Home", Root: cfg.AdminWorkspaceRoot}})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.close()

	reached := false
	handler := svc.sessionGate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = true
		w.WriteHeader(http.StatusOK)
	}), serviceOpenCode)

	// Frame document without a cookie: sign-in page, no challenge header.
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Sec-Fetch-Dest", "iframe")
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("iframe status = %d, want 401", rec.Code)
	}
	if got := rec.Header().Get("WWW-Authenticate"); got != "" {
		t.Fatalf("gate issued a browser challenge: %q", got)
	}
	if got := rec.Header().Get("Content-Type"); !strings.HasPrefix(got, "text/html") {
		t.Fatalf("iframe content type = %q, want text/html", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("iframe cache control = %q, want no-store", got)
	}
	body := rec.Body.String()
	for _, want := range []string{openCodeAuthMessage, cfg.TrustedOrigin, "/ui/"} {
		if !strings.Contains(body, want) {
			t.Fatalf("sign-in page missing %q:\n%s", want, body)
		}
	}
	if reached {
		t.Fatal("gate let an anonymous frame through")
	}

	// An unknown or expired cookie takes the same path, not a silent 401 body.
	req = httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Sec-Fetch-Dest", "iframe")
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: "not-a-session"})
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), openCodeAuthMessage) {
		t.Fatalf("stale cookie status = %d body = %q", rec.Code, rec.Body.String())
	}

	// XHR/asset requests keep the compact JSON contract.
	req = httptest.NewRequest(http.MethodGet, "/global/health", nil)
	req.Header.Set("Sec-Fetch-Dest", "empty")
	req.Header.Set("Accept", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("xhr status = %d, want 401", rec.Code)
	}
	if got := rec.Header().Get("Content-Type"); !strings.HasPrefix(got, "application/json") {
		t.Fatalf("xhr content type = %q, want application/json", got)
	}
	if !strings.Contains(rec.Body.String(), "authentication required") {
		t.Fatalf("xhr body = %q", rec.Body.String())
	}
}

func userIDOf(t *testing.T, svc *authService, username string) string {
	t.Helper()
	user, err := svc.store.getUserByUsername(context.Background(), username)
	if err != nil {
		t.Fatalf("user %s: %v", username, err)
	}
	return user.ID
}

// A session used regularly must not hit the wall at its original TTL: the
// expiry slides once less than half is left, so a daily user never sees the
// "sign in again" 401 that the mobile app read as bad credentials.
func TestSessionSlidesBeforeExpiry(t *testing.T) {
	cfg := testAuthConfig(t)
	store, err := openAuthStore(cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	ctx := context.Background()
	user := authUser{Username: "slide", DisplayName: "Slide", Role: roleUser, Status: statusActive, WorkspaceRoot: "/tmp/slide"}
	if err := store.createUser(ctx, user, "password12345"); err != nil {
		t.Fatal(err)
	}
	created, err := store.getUserByUsername(ctx, "slide")
	if err != nil {
		t.Fatal(err)
	}
	ttl := 2 * time.Hour
	token, _, err := store.createSession(ctx, created.ID, ttl, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}

	expiry := func() time.Time {
		t.Helper()
		var raw string
		if err := store.db.QueryRowContext(ctx, `SELECT expires_at FROM sessions WHERE token_hash = ?`, tokenHash(token)).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		parsed, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			t.Fatal(err)
		}
		return parsed
	}

	// Plenty of life left: activity is recorded but the expiry stays put.
	original := expiry()
	old_seen := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)
	if _, err := store.db.ExecContext(ctx, `UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?`, old_seen, tokenHash(token)); err != nil {
		t.Fatal(err)
	}
	lastSeen := func() string {
		t.Helper()
		var raw string
		if err := store.db.QueryRowContext(ctx, `SELECT last_seen_at FROM sessions WHERE token_hash = ?`, tokenHash(token)).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		return raw
	}
	_ = lastSeen()
	if store.touchSession(ctx, token, ttl) {
		t.Fatal("expiry slid while more than half the TTL remained")
	}
	if !expiry().Equal(original) {
		t.Fatal("expiry changed without a slide")
	}
	if seen := lastSeen(); seen == old_seen {
		t.Fatal("last_seen_at did not record activity outside the renewal window")
	}

	// Inside the last half: the expiry moves out and the session survives.
	soon := time.Now().UTC().Add(ttl / 4).Format(time.RFC3339)
	if _, err := store.db.ExecContext(ctx, `UPDATE sessions SET expires_at = ? WHERE token_hash = ?`, soon, tokenHash(token)); err != nil {
		t.Fatal(err)
	}
	if !store.touchSession(ctx, token, ttl) {
		t.Fatal("expiry did not slide inside the renewal window")
	}
	if remaining := time.Until(expiry()); remaining < ttl-time.Minute {
		t.Fatalf("slid expiry left %s, want about %s", remaining, ttl)
	}
	if _, err := store.sessionUser(ctx, token); err != nil {
		t.Fatalf("session unusable after slide: %v", err)
	}
}

// A session past its expiry must not be resurrected by the slide.
func TestExpiredSessionIsNotRevived(t *testing.T) {
	cfg := testAuthConfig(t)
	store, err := openAuthStore(cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	ctx := context.Background()
	user := authUser{Username: "stale", DisplayName: "Stale", Role: roleUser, Status: statusActive, WorkspaceRoot: "/tmp/stale"}
	if err := store.createUser(ctx, user, "password12345"); err != nil {
		t.Fatal(err)
	}
	created, err := store.getUserByUsername(ctx, "stale")
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := store.createSession(ctx, created.ID, time.Minute, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}
	past := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)
	if _, err := store.db.ExecContext(ctx, `UPDATE sessions SET expires_at = ? WHERE token_hash = ?`, past, tokenHash(token)); err != nil {
		t.Fatal(err)
	}
	store.touchSession(ctx, token, time.Hour)
	if _, err := store.sessionUser(ctx, token); err == nil {
		t.Fatal("expired session was revived")
	}
}

func TestRequestIPTrustsForwardedHeadersOnlyFromLoopback(t *testing.T) {
	proxied := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	proxied.RemoteAddr = "127.0.0.1:54321"
	proxied.Header.Set("X-Real-IP", "100.88.4.2")
	if got := requestIP(proxied); got != "100.88.4.2" {
		t.Fatalf("X-Real-IP from loopback = %q, want 100.88.4.2", got)
	}

	forwarded := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	forwarded.RemoteAddr = "127.0.0.1:54321"
	forwarded.Header.Set("X-Forwarded-For", "100.88.4.3, 10.0.0.1")
	if got := requestIP(forwarded); got != "100.88.4.3" {
		t.Fatalf("first X-Forwarded-For entry = %q, want 100.88.4.3", got)
	}

	direct := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	direct.RemoteAddr = "203.0.113.9:40000"
	direct.Header.Set("X-Real-IP", "100.88.4.4")
	if got := requestIP(direct); got != "203.0.113.9" {
		t.Fatalf("direct client spoofed a forwarded IP: got %q, want 203.0.113.9", got)
	}
}

func TestLoginLimiterBlocksAfterFiveAndReportsRetry(t *testing.T) {
	limiter := newLoginLimiter()
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	for i := 0; i < 5; i++ {
		allowed, retry := limiter.allow("raxxaradmin", now)
		if !allowed || retry != 0 {
			t.Fatalf("attempt %d = (%v, %v), want (true, 0)", i+1, allowed, retry)
		}
	}
	allowed, retry := limiter.allow("raxxaradmin", now)
	if allowed {
		t.Fatal("sixth attempt inside the window was allowed")
	}
	if retry < 4*time.Minute || retry > 5*time.Minute {
		t.Fatalf("retry = %v, want about 5m", retry)
	}

	// A different client has its own bucket.
	if allowed, _ := limiter.allow("198.51.100.7", now); !allowed {
		t.Fatal("another client inherited the first client's limit")
	}

	limiter.reset("raxxaradmin")
	if allowed, _ := limiter.allow("raxxaradmin", now); !allowed {
		t.Fatal("reset did not clear the bucket")
	}
}

func TestLoginLimiterWindowDrains(t *testing.T) {
	limiter := newLoginLimiter()
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	for i := 0; i < 5; i++ {
		limiter.allow("raxxaradmin", now)
	}
	later := now.Add(5*time.Minute + time.Second)
	if allowed, retry := limiter.allow("raxxaradmin", later); !allowed || retry != 0 {
		t.Fatalf("after the window = (%v, %v), want (true, 0)", allowed, retry)
	}
}
