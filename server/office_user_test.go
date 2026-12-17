package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func userRequest(user authUser, target string) *http.Request {
	request := httptest.NewRequest(http.MethodGet, target, nil)
	return request.WithContext(context.WithValue(request.Context(), authContextKey{}, user))
}

func TestOfficeDocumentsHandlerScopesUsersToTheirHome(t *testing.T) {
	var gotQuery string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotQuery = r.URL.Query().Get("prefix")
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`{"files":[{"id":"abc","label":"a.docx"}]}`))
	}))
	defer upstream.Close()
	parsed, _ := url.Parse(upstream.URL)
	svc := &authService{officeUpstream: parsed}
	alice := authUser{ID: "u1", Username: "alice", DisplayName: "Alice", Role: roleUser}

	rec := httptest.NewRecorder()
	svc.officeDocumentsHandler(rec, userRequest(alice, "/api/office/documents"))
	if rec.Code != http.StatusOK || gotQuery != "alice/" {
		t.Fatalf("status = %d prefix = %q body = %s", rec.Code, gotQuery, rec.Body.String())
	}
	var payload struct {
		Documents []officeDocument `json:"documents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil || len(payload.Documents) != 1 || payload.Documents[0].Label != "a.docx" {
		t.Fatalf("payload = %+v err = %v", payload, err)
	}
}

func TestOfficeTokenHandlerRejectsAnotherUsersDocument(t *testing.T) {
	svc := &authService{}
	alice := authUser{ID: "u1", Username: "alice", DisplayName: "Alice", Role: roleUser}
	id := base64.RawURLEncoding.EncodeToString([]byte("users:alice/home/a.docx"))
	rec := httptest.NewRecorder()
	svc.officeTokenHandler(rec, userRequest(alice, "/api/office/token?document="+url.QueryEscape(id)))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &payload)
	if !strings.HasPrefix(payload.Token, "rlsu.alice.") {
		t.Fatalf("token = %q", payload.Token)
	}
	otherID := base64.RawURLEncoding.EncodeToString([]byte("users:bob/home/b.docx"))
	rec = httptest.NewRecorder()
	svc.officeTokenHandler(rec, userRequest(alice, "/api/office/token?document="+url.QueryEscape(otherID)))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-user status = %d", rec.Code)
	}
}

func TestUserOfficeCreateWritesScopedDocx(t *testing.T) {
	var token, bodyLen, override string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/wopi/files/") || !strings.HasSuffix(r.URL.Path, "/contents") {
			t.Fatalf("path = %s", r.URL.Path)
		}
		token = r.URL.Query().Get("access_token")
		override = r.Header.Get("X-WOPI-Override")
		body, _ := io.ReadAll(r.Body)
		bodyLen = fmt.Sprintf("%d:%s", len(body), string(body[:2]))
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	parsed, _ := url.Parse(upstream.URL)
	dir := t.TempDir()
	svc := &authService{officeUpstream: parsed}
	alice := authUser{ID: "u1", Username: "alice", DisplayName: "Alice", Role: roleUser, WorkspaceRoot: dir}
	request := httptest.NewRequest(http.MethodPost, "/api/office/user-create", strings.NewReader(`{"name":"note.docx"}`))
	request = request.WithContext(context.WithValue(request.Context(), authContextKey{}, alice))
	rec := httptest.NewRecorder()
	svc.userOfficeCreateHandler(rec, request)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d body = %s", rec.Code, rec.Body.String())
	}
	if !strings.HasPrefix(token, "rlsu.alice.") || override != "PUT" || !strings.HasSuffix(bodyLen, "PK") {
		t.Fatalf("token = %q override = %q body = %s", token, override, bodyLen)
	}
	// The second create must refuse to overwrite.
	if err := os.WriteFile(filepath.Join(dir, "note.docx"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	request = httptest.NewRequest(http.MethodPost, "/api/office/user-create", strings.NewReader(`{"name":"note.docx"}`))
	request = request.WithContext(context.WithValue(request.Context(), authContextKey{}, alice))
	rec = httptest.NewRecorder()
	svc.userOfficeCreateHandler(rec, request)
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate status = %d", rec.Code)
	}
}
