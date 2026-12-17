package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// The deployed cockpit lives on https://real-life.dev, not loopback. The files
// and telemetry upgrade must accept the configured origin; that is issue #40.
func TestFilesWSAcceptsTrustedOrigin(t *testing.T) {
	watcher, err := newRepoWatcher(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer watcher.close()
	url, closeServer := wsTestServer(t, watcher, "https://real-life.dev")
	defer closeServer()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	header := http.Header{}
	header.Set("Origin", "https://real-life.dev")
	conn, resp, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: header})
	if err != nil {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		t.Fatalf("trusted origin refused: status=%d err=%v", status, err)
	}
	conn.Close(websocket.StatusNormalClosure, "bye")
}

func TestFilesWSStillRejectsForeignOrigin(t *testing.T) {
	watcher, err := newRepoWatcher(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer watcher.close()
	url, closeServer := wsTestServer(t, watcher, "https://real-life.dev")
	defer closeServer()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	header := http.Header{}
	header.Set("Origin", "https://evil.example")
	_, resp, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: header})
	if err == nil {
		t.Fatal("foreign origin was accepted")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("response = %+v, want 403", resp)
	}
}

// A native client has no cookie and no Origin; a header token is proof the
// browser could not forge, so it is accepted from any Origin. A cookie client
// must still come from the cockpit origin or loopback (CSWSH guard).
func TestWSHeaderTokenSkipsOriginCookieDoesNot(t *testing.T) {
	foreign := "https://evil.example"
	trusted := "https://real-life.dev"

	tokenRequest := httptest.NewRequest(http.MethodGet, "/ws/files", nil)
	tokenRequest.Header.Set("Origin", "http://10.66.0.4:8788")
	tokenRequest.Header.Set(sessionTokenHeader, "session-value")
	if !wsOriginAllowed(tokenRequest, trusted) {
		t.Fatal("header-token client was refused")
	}
	if !wsAcceptOptions(tokenRequest, trusted).InsecureSkipVerify {
		t.Fatal("header-token client should not be held to the origin pattern list")
	}

	cookieRequest := httptest.NewRequest(http.MethodGet, "/ws/files", nil)
	cookieRequest.Header.Set("Origin", foreign)
	cookieRequest.AddCookie(&http.Cookie{Name: sessionCookie, Value: "session-value"})
	if wsOriginAllowed(cookieRequest, trusted) {
		t.Fatal("cookie client from a foreign origin was allowed")
	}

	cookieTrusted := httptest.NewRequest(http.MethodGet, "/ws/files", nil)
	cookieTrusted.Header.Set("Origin", trusted)
	cookieTrusted.AddCookie(&http.Cookie{Name: sessionCookie, Value: "session-value"})
	if !wsOriginAllowed(cookieTrusted, trusted) {
		t.Fatal("cookie client on the cockpit origin was refused")
	}

	anonymous := httptest.NewRequest(http.MethodGet, "/ws/files", nil)
	anonymous.Header.Set("Origin", foreign)
	if wsOriginAllowed(anonymous, trusted) {
		t.Fatal("anonymous foreign origin was allowed")
	}
}

func TestWSPatternsIncludeTrustedOrigin(t *testing.T) {
	patterns := strings.Join(wsOriginPatterns("https://real-life.dev"), " ")
	for _, want := range []string{"127.0.0.1:*", "localhost:*", "real-life.dev", "real-life.dev:*"} {
		if !strings.Contains(patterns, want) {
			t.Fatalf("patterns %q missing %q", patterns, want)
		}
	}
}

// The phone has no cookie jar: the same session presented as a header must
// authenticate, and unsafe methods must not demand a CSRF token it cannot hold.
func TestHeaderSessionAuthenticatesWithoutCSRF(t *testing.T) {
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
	session, _ := loginCookies(t, svc, "admin", "password12345")

	var seen string
	handler := svc.protect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := userFromRequest(r)
		if !ok {
			t.Error("no user in context")
		}
		seen = user.Username
		w.WriteHeader(http.StatusOK)
	}))

	for _, credential := range []struct {
		name   string
		header string
		value  string
	}{
		{"X-RLS-Token", sessionTokenHeader, session.Value},
		{"Bearer", "Authorization", "Bearer " + session.Value},
	} {
		seen = ""
		req := httptest.NewRequest(http.MethodPost, "/api/office/create", strings.NewReader(`{}`))
		req.Header.Set(credential.header, credential.value)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d: %s", credential.name, rec.Code, rec.Body.String())
		}
		if seen != "admin" {
			t.Fatalf("%s user = %q", credential.name, seen)
		}
	}

	// The Basic credential nginx injects on the seam must never be read as a session.
	req := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	req.Header.Set("Authorization", "Basic b3BlbmNvZGU6c2VjcmV0")
	if token := sessionToken(req); token != "" {
		t.Fatalf("Basic auth was read as a session token: %q", token)
	}
}

// A native login asks for the session token in the body because it has no
// cookie jar; a browser login must not receive it.
func TestNativeLoginReturnsSessionToken(t *testing.T) {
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
		Username: "bob", DisplayName: "Bob", Role: roleUser, Status: statusActive,
		WorkspaceRoot: filepath.Join(cfg.UsersRoot, "bob", "home"),
	}, "password12345"); err != nil {
		t.Fatal(err)
	}

	body := `{"username":"admin","password":"password12345"}`
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(nativeClientHeader, "native")
	rec := httptest.NewRecorder()
	svc.loginHandler(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("login status = %d: %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Token == "" {
		t.Fatal("native login did not return a session token")
	}

	// The token works as a header credential on a protected route.
	protected := svc.protect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, _ := userFromRequest(r)
		w.Header().Set("X-Test-User", user.Username)
		w.WriteHeader(http.StatusOK)
	}))
	check := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	check.Header.Set(sessionTokenHeader, payload.Token)
	checkRec := httptest.NewRecorder()
	protected.ServeHTTP(checkRec, check)
	if checkRec.Code != http.StatusOK || checkRec.Header().Get("X-Test-User") != "admin" {
		t.Fatalf("token auth = %d user=%q", checkRec.Code, checkRec.Header().Get("X-Test-User"))
	}

	// A browser login (no native header) must not leak the token in JSON.
	plain := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(body))
	plain.Header.Set("Content-Type", "application/json")
	plainRec := httptest.NewRecorder()
	svc.loginHandler(plainRec, plain)
	if strings.Contains(plainRec.Body.String(), `"token"`) {
		t.Fatalf("browser login leaked a token: %s", plainRec.Body.String())
	}

	// The retired shared phone token is not a credential any more.
	phone := httptest.NewRequest(http.MethodGet, "/api/repos", nil)
	phone.Header.Set("X-RLS-Phone-Token", "phone-secret")
	phoneRec := httptest.NewRecorder()
	protected.ServeHTTP(phoneRec, phone)
	if phoneRec.Code != http.StatusUnauthorized {
		t.Fatalf("retired phone token still authenticates: %d", phoneRec.Code)
	}
}

// A WebView cannot send headers, so it redeems a single-use ticket on the WS
// URL. The ticket opens one upgrade and cannot be replayed.
func TestWSTicketIssuesRedeemsOnce(t *testing.T) {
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
	session, _ := loginCookies(t, svc, "admin", "password12345")

	issue := httptest.NewRequest(http.MethodPost, "/api/auth/ws-ticket", nil)
	issue.Header.Set(sessionTokenHeader, session.Value)
	rec := httptest.NewRecorder()
	svc.protect(http.HandlerFunc(svc.wsTicketHandler)).ServeHTTP(rec, issue)
	if rec.Code != http.StatusOK {
		t.Fatalf("issue status = %d: %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Ticket string `json:"ticket"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil || payload.Ticket == "" {
		t.Fatalf("no ticket: %v %s", err, rec.Body.String())
	}

	watcher, err := newRepoWatcher(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer watcher.close()
	server := httptest.NewServer(svc.protect(filesWSHandler(watcher, "https://real-life.dev")))
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/ws/files?ticket=" + payload.Ticket

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, resp, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		t.Fatalf("ticket upgrade failed: status=%d err=%v", status, err)
	}
	conn.Close(websocket.StatusNormalClosure, "bye")

	// Replay is refused.
	replayCtx, replayCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer replayCancel()
	if _, resp, err := websocket.Dial(replayCtx, wsURL, nil); err == nil {
		t.Fatal("a ticket was replayed")
	} else if resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("replay response = %+v", resp)
	}

	// A ticket off a websocket path is not a credential.
	offPath := httptest.NewRequest(http.MethodGet, "/api/repos?ticket="+payload.Ticket, nil)
	if _, ok := svc.wsTicketUser(offPath); ok {
		t.Fatal("ticket accepted outside /ws/")
	}
}

func TestWSTicketExpires(t *testing.T) {
	tickets := newWSTickets()
	ticket, _, err := tickets.issue("usr_1", -time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := tickets.redeem(ticket); ok {
		t.Fatal("expired ticket redeemed")
	}
	if _, ok := tickets.redeem("not-a-ticket"); ok {
		t.Fatal("unknown ticket redeemed")
	}
}
