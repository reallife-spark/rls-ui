package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestServiceVaultSealsAndOpensCredentials(t *testing.T) {
	path := filepath.Join(t.TempDir(), "service.key")
	vault, err := newServiceVault(path)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("key mode = %o, want 600", info.Mode().Perm())
	}
	sealed, err := vault.seal("temporary-password")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(sealed, "temporary-password") {
		t.Fatal("sealed value leaks the plaintext")
	}
	opened, err := vault.open(sealed)
	if err != nil {
		t.Fatal(err)
	}
	if opened != "temporary-password" {
		t.Fatalf("round trip = %q", opened)
	}

	other, err := newServiceVault(filepath.Join(t.TempDir(), "other.key"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.open(sealed); err == nil {
		t.Fatal("a different key opened the sealed value")
	}
}

// stubGitea implements the small admin surface the adapter uses.
type stubGitea struct {
	mu      sync.Mutex
	users   map[string]bool
	calls   []string
	create  int
	patches int
}

func newStubGitea() *stubGitea {
	return &stubGitea{users: map[string]bool{}}
}

func (s *stubGitea) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/users/{username}", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		name := r.PathValue("username")
		s.calls = append(s.calls, "lookup "+name)
		if !s.users[name] {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"login":"` + name + `"}`))
	})
	mux.HandleFunc("POST /api/v1/admin/users", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		name, _ := body["username"].(string)
		s.mu.Lock()
		defer s.mu.Unlock()
		s.users[name] = true
		s.create++
		s.calls = append(s.calls, "create "+name)
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"login":"` + name + `"}`))
	})
	mux.HandleFunc("PATCH /api/v1/admin/users/{username}", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.patches++
		s.calls = append(s.calls, "patch "+r.PathValue("username"))
		w.WriteHeader(http.StatusOK)
	})
	mux.HandleFunc("PUT /api/v1/teams/{id}/members/{username}", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.calls = append(s.calls, "team "+r.PathValue("id"))
		w.WriteHeader(http.StatusNoContent)
	})
	return mux
}

func provisionTestService(t *testing.T, giteaURL string) (*authService, authUser) {
	t.Helper()
	cfg := testAuthConfig(t)
	writeTemplateFixture(t, cfg.TemplateRoot)
	if giteaURL != "" {
		cfg.Gitea = &GiteaConfig{APIURL: giteaURL, AdminToken: "admin-token", TeamIDs: []int{7}}
	}
	svc, err := newAuthService(cfg, []RepoConfig{{ID: "home", Label: "Admin Home", Root: cfg.AdminWorkspaceRoot}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { svc.close() })
	if err := svc.store.createUser(context.Background(), authUser{
		Username: "bob", DisplayName: "Bob", Role: roleUser, Status: statusActive,
		WorkspaceRoot: filepath.Join(cfg.UsersRoot, "bob", "home"), MustChangePassword: true,
	}, "password12345"); err != nil {
		t.Fatal(err)
	}
	user, err := svc.store.getUserByUsername(context.Background(), "bob")
	if err != nil {
		t.Fatal(err)
	}
	return svc, user
}

func statusOf(rows []userService, service string) userService {
	for _, row := range rows {
		if row.Service == service {
			return row
		}
	}
	return userService{}
}

func TestEnsureUserServicesFansOutToEveryService(t *testing.T) {
	gitea := newStubGitea()
	server := httptest.NewServer(gitea.handler())
	defer server.Close()
	svc, user := provisionTestService(t, server.URL)

	rows := svc.ensureUserServices(context.Background(), user, "temporary-pass-1", "")
	if len(rows) != len(provisionedServices) {
		t.Fatalf("rows = %d, want %d", len(rows), len(provisionedServices))
	}
	for _, service := range []string{serviceUI, serviceHost, serviceGitea, serviceFiles, serviceTerminal} {
		if got := statusOf(rows, service); got.Status != serviceStatusReady {
			t.Fatalf("%s status = %q (%s)", service, got.Status, got.Detail)
		}
	}
	for _, service := range []string{serviceOpenCode, serviceOffice, serviceVM} {
		if got := statusOf(rows, service); got.Status != serviceStatusOnDemand {
			t.Fatalf("%s status = %q", service, got.Status)
		}
	}
	if gitea.create != 1 {
		t.Fatalf("gitea create calls = %d", gitea.create)
	}
	if !containsString(gitea.calls, "team 7") {
		t.Fatalf("team membership not applied: %v", gitea.calls)
	}

	// The forge credential is sealed at rest and readable by the vault.
	stored, err := svc.store.userService(context.Background(), user.ID, serviceGitea)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Credential == "" || strings.Contains(stored.Credential, "temporary-pass-1") {
		t.Fatalf("credential not sealed: %q", stored.Credential)
	}
	if opened, err := svc.vault.open(stored.Credential); err != nil || opened != "temporary-pass-1" {
		t.Fatalf("vault open = %q, %v", opened, err)
	}

	// A second run is idempotent and does not create the forge user again.
	svc.ensureUserServices(context.Background(), user, "temporary-pass-1", "")
	if gitea.create != 1 {
		t.Fatalf("idempotent run created the user again: %d", gitea.create)
	}
}

func TestEnsureUserServicesMarksGiteaDegradedWhenUnreachable(t *testing.T) {
	svc, user := provisionTestService(t, "http://127.0.0.1:1")
	rows := svc.ensureUserServices(context.Background(), user, "temporary-pass-1", "")
	if got := statusOf(rows, serviceGitea); got.Status != serviceStatusDegraded {
		t.Fatalf("gitea status = %q (%s)", got.Status, got.Detail)
	}
	if got := statusOf(rows, serviceHost); got.Status != serviceStatusReady {
		t.Fatalf("host should still be ready, got %q (%s)", got.Status, got.Detail)
	}
}

func TestEnsureUserServicesRetryRepairsOneService(t *testing.T) {
	gitea := newStubGitea()
	server := httptest.NewServer(gitea.handler())
	defer server.Close()
	svc, user := provisionTestService(t, server.URL)
	svc.ensureUserServices(context.Background(), user, "temporary-pass-1", "")

	// Simulate a failed forge step, then retry just that service.
	row, err := svc.store.userService(context.Background(), user.ID, serviceGitea)
	if err != nil {
		t.Fatal(err)
	}
	row.Status = serviceStatusDegraded
	svc.persistService(context.Background(), user.ID, row)

	retried := svc.ensureUserServices(context.Background(), user, "temporary-pass-1", serviceGitea)
	if len(retried) != 1 || retried[0].Status != serviceStatusReady {
		t.Fatalf("retry = %+v", retried)
	}
}

func TestServicePermissionsValidateAndGateRequests(t *testing.T) {
	for _, tc := range []struct {
		service    string
		permission string
		want       bool
	}{
		{serviceGitea, permissionRead, true},
		{serviceGitea, permissionAdmin, true},
		{serviceGitea, permissionOwn, false},
		{serviceVM, permissionOff, true},
		{serviceVM, permissionRead, false},
		{serviceTerminal, permissionHost, true},
	} {
		if got := validServicePermission(tc.service, tc.permission); got != tc.want {
			t.Fatalf("%s/%s = %v, want %v", tc.service, tc.permission, got, tc.want)
		}
	}

	svc, user := provisionTestService(t, "")
	handler := svc.protect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodGet, "/api/repos", nil)
	req = req.WithContext(context.WithValue(req.Context(), authContextKey{}, user))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	// No session in the cookie/header, so protect answers 401 before the flag.
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d", rec.Code)
	}
}

func TestServiceFlagDeniesADisabledSurface(t *testing.T) {
	svc, user := provisionTestService(t, "")
	if err := svc.setServicePermission(context.Background(), user, serviceFiles, permissionNone); err != nil {
		t.Fatal(err)
	}
	if svc.allowServiceRequest(context.Background(), user, serviceFiles) {
		t.Fatal("files=none was still allowed")
	}
	if !svc.allowServiceRequest(context.Background(), user, serviceOffice) {
		t.Fatal("office default (own) was denied")
	}
	// Invalid values never reach storage.
	if err := svc.setServicePermission(context.Background(), user, serviceGitea, permissionOwn); err == nil {
		t.Fatal("invalid gitea permission accepted")
	}
}

func TestAdminCreateUserReturnsServiceMatrix(t *testing.T) {
	gitea := newStubGitea()
	server := httptest.NewServer(gitea.handler())
	defer server.Close()
	svc, _ := provisionTestService(t, server.URL)

	actor, err := svc.store.getUserByUsername(context.Background(), "bob")
	if err != nil {
		t.Fatal(err)
	}
	body := `{"username":"carol","displayName":"Carol","email":"carol@example.test"}`
	req := httptest.NewRequest(http.MethodPost, "/api/admin/users", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(context.WithValue(req.Context(), authContextKey{}, actor))
	rec := httptest.NewRecorder()
	svc.adminCreateUser(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		TemporaryPassword string        `json:"temporaryPassword"`
		Services          []userService `json:"services"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.TemporaryPassword == "" {
		t.Fatal("no one-time password returned")
	}
	if len(payload.Services) != len(provisionedServices) {
		t.Fatalf("services = %d, want %d", len(payload.Services), len(provisionedServices))
	}
	if got := statusOf(payload.Services, serviceGitea); got.Status != serviceStatusReady {
		t.Fatalf("gitea = %+v", got)
	}
	if !containsString(gitea.calls, "create carol") {
		t.Fatalf("forge user not created: %v", gitea.calls)
	}
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func TestAdminCheckEndpoint(t *testing.T) {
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
	handler := svc.protect(svc.adminOnly(http.HandlerFunc(svc.adminCheckHandler)))

	adminSession, _ := loginCookies(t, svc, "admin", "password12345")
	req := httptest.NewRequest(http.MethodGet, "/api/auth/admin", nil)
	req.AddCookie(adminSession)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("admin status = %d: %s", rec.Code, rec.Body.String())
	}

	userSession, _ := loginCookies(t, svc, "bob", "password12345")
	req = httptest.NewRequest(http.MethodGet, "/api/auth/admin", nil)
	req.AddCookie(userSession)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("user status = %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/auth/admin", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous status = %d, want 401", rec.Code)
	}
	if got := rec.Header().Get("WWW-Authenticate"); got != "" {
		t.Fatalf("admin check issued a browser challenge: %q", got)
	}
}

func TestWhoamiReportsMappedForgeUser(t *testing.T) {
	cfg := testAuthConfig(t)
	cfg.Gitea = &GiteaConfig{
		APIURL: "http://127.0.0.1:1", AdminToken: "token",
		UserMap: map[string]string{"admin": "reallife-spark"},
	}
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
	session, _ := loginCookies(t, svc, "admin", "password12345")
	handler := svc.protect(http.HandlerFunc(svc.whoamiHandler))

	req := httptest.NewRequest(http.MethodGet, "/api/auth/whoami", nil)
	req.Header.Set(sessionTokenHeader, session.Value)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("X-RLS-User"); got != "admin" {
		t.Fatalf("X-RLS-User = %q", got)
	}
	if got := rec.Header().Get("X-RLS-Forge-User"); got != "reallife-spark" {
		t.Fatalf("X-RLS-Forge-User = %q", got)
	}

	anonymous := httptest.NewRecorder()
	handler.ServeHTTP(anonymous, httptest.NewRequest(http.MethodGet, "/api/auth/whoami", nil))
	if anonymous.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous status = %d, want 401", anonymous.Code)
	}
}
