package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestTOTPVerifiesAndRefusesReplay(t *testing.T) {
	secret, err := newTOTPSecret()
	if err != nil {
		t.Fatal(err)
	}
	at := time.Unix(1_800_000_000, 0).UTC()
	code, step, err := totpCodeAt(secret, at)
	if err != nil {
		t.Fatal(err)
	}
	if len(code) != 6 {
		t.Fatalf("code = %q", code)
	}
	if _, ok := verifyTOTP(secret, code, at, 0); !ok {
		t.Fatal("current code refused")
	}
	if got, ok := verifyTOTP(secret, code, at, step); ok {
		t.Fatalf("replayed code accepted at step %d", got)
	}
	prev, _, _ := totpCodeAt(secret, at.Add(-totpPeriod*time.Second))
	if _, ok := verifyTOTP(secret, prev, at, 0); !ok {
		t.Fatal("previous step should be accepted within the drift window")
	}
	if _, ok := verifyTOTP(secret, "000000", at, 0); ok && code != "000000" {
		t.Fatal("wrong code accepted")
	}
	if _, ok := verifyTOTP(secret, code, at.Add(5*time.Minute), 0); ok {
		t.Fatal("stale code accepted")
	}
}

func TestTOTPLoginChallengeAndRecovery(t *testing.T) {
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

	// Enrollment: setup returns a secret, enable verifies one code and returns
	// recovery codes exactly once.
	setup := httptest.NewRequest(http.MethodPost, "/api/auth/totp/setup", nil)
	setup.Header.Set(sessionTokenHeader, session.Value)
	rec := httptest.NewRecorder()
	svc.protect(http.HandlerFunc(svc.totpSetupHandler)).ServeHTTP(rec, setup)
	if rec.Code != http.StatusOK {
		t.Fatalf("setup = %d: %s", rec.Code, rec.Body.String())
	}
	var setupPayload struct {
		Secret string `json:"secret"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &setupPayload); err != nil || setupPayload.Secret == "" {
		t.Fatalf("setup payload: %v %s", err, rec.Body.String())
	}
	code, _, err := totpCodeAt(setupPayload.Secret, nowUTCtime())
	if err != nil {
		t.Fatal(err)
	}
	enable := httptest.NewRequest(http.MethodPost, "/api/auth/totp/enable", strings.NewReader(`{"code":"`+code+`"}`))
	enable.Header.Set(sessionTokenHeader, session.Value)
	rec = httptest.NewRecorder()
	svc.protect(http.HandlerFunc(svc.totpEnableHandler)).ServeHTTP(rec, enable)
	if rec.Code != http.StatusOK {
		t.Fatalf("enable = %d: %s", rec.Code, rec.Body.String())
	}
	var enablePayload struct {
		RecoveryCodes []string `json:"recoveryCodes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &enablePayload); err != nil || len(enablePayload.RecoveryCodes) != totpRecovery {
		t.Fatalf("recovery codes: %v %s", err, rec.Body.String())
	}

	login := func(code string) *httptest.ResponseRecorder {
		body := `{"username":"admin","password":"password12345"`
		if code != "" {
			body += `,"code":"` + code + `"`
		}
		body += `}`
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		svc.loginHandler(rec, req)
		return rec
	}

	// Password alone is not a session any more.
	rec = login("")
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "totp_required") {
		t.Fatalf("password-only login = %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), `"token"`) {
		t.Fatal("password-only login issued a token")
	}

	// A fresh code works; the same code cannot be replayed. Enrollment consumed
	// the current step, so this uses the next one.
	code, _, _ = totpCodeAt(setupPayload.Secret, nowUTCtime().Add(31*time.Second))
	if rec = login(code); rec.Code != http.StatusOK {
		t.Fatalf("code login = %d %s", rec.Code, rec.Body.String())
	}
	if rec = login(code); rec.Code != http.StatusUnauthorized {
		t.Fatalf("replayed code login = %d %s", rec.Code, rec.Body.String())
	}

	// A recovery code works once.
	recovery := enablePayload.RecoveryCodes[0]
	if rec = login(recovery); rec.Code != http.StatusOK {
		t.Fatalf("recovery login = %d %s", rec.Code, rec.Body.String())
	}
	if rec = login(recovery); rec.Code != http.StatusUnauthorized {
		t.Fatalf("recovery code reused = %d", rec.Code)
	}
}
