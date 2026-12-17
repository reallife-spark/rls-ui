package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func minimalDocx(marker string) ([]byte, error) {
	var buffer bytes.Buffer
	archive := zip.NewWriter(&buffer)
	files := map[string]string{
		"[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
			`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
			`<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
			`<Default Extension="xml" ContentType="application/xml"/>` +
			`<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
			`</Types>`,
		"_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
			`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
			`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
			`</Relationships>`,
		"word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
			`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
			`<w:body><w:p><w:r><w:t xml:space="preserve">` + marker + `</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`,
	}
	for name, body := range files {
		writer, err := archive.Create(name)
		if err != nil {
			return nil, err
		}
		if _, err := writer.Write([]byte(body)); err != nil {
			return nil, err
		}
	}
	if err := archive.Close(); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

func userOfficeToken(sessionUser authUser, id string) string {
	hash := sha256.Sum256([]byte(id))
	fragment := fmt.Sprintf("%x", hash[:4])
	name := base64.RawURLEncoding.EncodeToString([]byte(sessionUser.DisplayName))
	return fmt.Sprintf("rlsu.%s.%s.%s", sessionUser.Username, fragment, name)
}

func (a *authService) userOfficeCreateHandler(w http.ResponseWriter, r *http.Request) {
	sessionUser, ok := userFromRequest(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	if sessionUser.Role == roleAdmin {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "the admin uses the shared office bridge"})
		return
	}
	if a.officeUpstream == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "office is not configured"})
		return
	}
	var body struct {
		Name string `json:"name"`
	}
	if err := jsonBody(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid document request"})
		return
	}
	name := strings.TrimSpace(body.Name)
	if len(name) < 5 || len(name) > 123 || !strings.HasSuffix(strings.ToLower(name), ".docx") ||
		strings.ContainsAny(name, "/\\") || strings.Contains(name, "..") ||
		name[0] == '.' {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name must be a safe .docx filename"})
		return
	}
	target := filepath.Join(sessionUser.WorkspaceRoot, name)
	if _, err := os.Stat(target); err == nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "document already exists"})
		return
	}
	rel := sessionUser.Username + "/home/" + name
	id := base64.RawURLEncoding.EncodeToString([]byte("users:" + rel))
	docx, err := minimalDocx(strings.TrimSuffix(name, filepath.Ext(name)))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not build document"})
		return
	}
	putURL := strings.TrimRight(a.officeUpstream.String(), "/") + "/wopi/files/" + url.PathEscape(id) + "/contents?access_token=" + url.QueryEscape(userOfficeToken(sessionUser, id))
	request, err := http.NewRequestWithContext(r.Context(), http.MethodPost, putURL, bytes.NewReader(docx))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not build request"})
		return
	}
	request.Header.Set("X-WOPI-Override", "PUT")
	request.Header.Set("Content-Type", "application/octet-stream")
	client := &http.Client{Timeout: 20 * time.Second}
	response, err := client.Do(request)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "office write failed"})
		return
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": fmt.Sprintf("office write returned %d", response.StatusCode)})
		return
	}
	if a.store != nil {
		a.store.audit(r.Context(), sessionUser.ID, "office-create", id, name)
	}
	writeJSON(w, http.StatusCreated, map[string]any{"document": officeDocument{ID: id, Label: name}})
}
