package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type officeDocument struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

func decodeWopiID(id string) (repo, rel string, ok bool) {
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(id))
	if err != nil {
		return "", "", false
	}
	parts := strings.SplitN(string(raw), ":", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return "", "", false
	}
	return parts[0], parts[1], true
}

func (a *authService) officeDocumentsHandler(w http.ResponseWriter, r *http.Request) {
	sessionUser, ok := userFromRequest(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	if a.officeUpstream == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "office is not configured"})
		return
	}
	endpoint := strings.TrimRight(a.officeUpstream.String(), "/") + "/manifest.json"
	if sessionUser.Role != roleAdmin {
		endpoint += "?root=users&prefix=" + url.QueryEscape(sessionUser.Username+"/")
	}
	client := &http.Client{Timeout: 10 * time.Second}
	response, err := client.Get(endpoint)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "office manifest unavailable"})
		return
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": fmt.Sprintf("office manifest returned %d", response.StatusCode)})
		return
	}
	var payload struct {
		Files []officeDocument `json:"files"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "invalid office manifest"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"documents": payload.Files})
}

func (a *authService) officeTokenHandler(w http.ResponseWriter, r *http.Request) {
	sessionUser, ok := userFromRequest(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	if sessionUser.Role == roleAdmin {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "the admin uses the shared office seat token"})
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("document"))
	repo, rel, ok := decodeWopiID(id)
	if !ok || repo != "users" || (rel != sessionUser.Username && !strings.HasPrefix(rel, sessionUser.Username+"/")) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "document is outside your Home"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"token": userOfficeToken(sessionUser, id)})
}
