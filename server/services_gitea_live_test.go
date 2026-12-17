package main

import (
	"context"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// Opt-in check against the real forge. Set both variables to run it:
//
//	RLS_GITEA_LIVE_URL=http://10.66.0.3:10009 \
//	RLS_GITEA_LIVE_TOKEN=$(gitea-cred gitea_token) \
//	go test ./... -run TestGiteaLive -v
//
// It creates a throwaway account, asserts the adapter's three operations and
// deletes the account again, so it leaves no users behind.
func TestGiteaLiveEnsureUserAndDisable(t *testing.T) {
	baseURL := strings.TrimSpace(os.Getenv("RLS_GITEA_LIVE_URL"))
	token := strings.TrimSpace(os.Getenv("RLS_GITEA_LIVE_TOKEN"))
	if baseURL == "" || token == "" {
		t.Skip("RLS_GITEA_LIVE_URL and RLS_GITEA_LIVE_TOKEN are not set")
	}
	client := newGiteaClient(&GiteaConfig{APIURL: baseURL, AdminToken: token})
	if client == nil {
		t.Fatal("client not built")
	}
	username := "rls-probe-" + strings.Split(uuid.NewString(), "-")[0]
	ctx := context.Background()
	defer func() {
		status, body, err := client.do(ctx, http.MethodDelete, giteaAdminUserPath(username)+"?purge=true", nil)
		if err != nil || (status != http.StatusNoContent && status != http.StatusOK) {
			t.Logf("cleanup %s: status=%d err=%v body=%s", username, status, err, strings.TrimSpace(string(body)))
		}
	}()

	user := authUser{Username: username, DisplayName: "Probe", Email: username + "@probe.real-life.dev"}
	externalID, err := client.ensureUser(ctx, user, "probe-password-123")
	if err != nil {
		t.Fatalf("ensureUser: %v", err)
	}
	if externalID != username {
		t.Fatalf("external id = %q", externalID)
	}
	// Idempotent second call adopts the existing account.
	if _, err := client.ensureUser(ctx, user, "probe-password-123"); err != nil {
		t.Fatalf("ensureUser twice: %v", err)
	}
	if err := client.setLoginAllowed(ctx, username, false); err != nil {
		t.Fatalf("disable: %v", err)
	}
	if err := client.setLoginAllowed(ctx, username, true); err != nil {
		t.Fatalf("enable: %v", err)
	}
	if err := client.setPassword(ctx, username, "probe-password-456"); err != nil {
		t.Fatalf("password: %v", err)
	}
}
