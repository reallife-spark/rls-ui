package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type fakeDocWriter struct {
	action string
	name   string
	text   string
	token  string
	stdout []byte
	err    error
}

func (writer *fakeDocWriter) Write(_ context.Context, action, name, text, token string) ([]byte, string, error) {
	writer.action, writer.name, writer.text, writer.token = action, name, text, token
	if writer.err != nil {
		return nil, "bridge detail", writer.err
	}
	return writer.stdout, "", nil
}

func TestParseLoopbackUpstreamSharedByOffice(t *testing.T) {
	empty, err := parseLoopbackUpstream("  ", "office")
	if err != nil || empty != nil {
		t.Fatalf("empty baseUrl = %v, %v; want nil, nil", empty, err)
	}
	valid, err := parseLoopbackUpstream("http://localhost:8090/", "office")
	if err != nil || valid == nil || valid.Host != "localhost:8090" || valid.Path != "" {
		t.Fatalf("loopback baseUrl = %v, %v", valid, err)
	}
	for _, raw := range []string{
		"https://example.test",
		"http://user:pass@127.0.0.1:8090",
		"http://127.0.0.1:8090/wopi",
		"ftp://127.0.0.1:8090",
	} {
		if got, err := parseLoopbackUpstream(raw, "office"); err == nil || got != nil {
			t.Errorf("baseUrl %q accepted: %v, %v", raw, got, err)
		}
	}
}

func TestLoadOfficeConfigIsOptionalAndLoopbackOnly(t *testing.T) {
	missing, err := loadOfficeConfig(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil || missing != nil {
		t.Fatalf("missing config = %v, %v; want nil, nil", missing, err)
	}

	path := filepath.Join(t.TempDir(), "daemon.json")
	body := `{"office":{"wopiBaseUrl":"http://127.0.0.1:8090"}}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	settings, err := loadOfficeConfig(path)
	if err != nil || settings == nil || settings.Upstream.Host != "127.0.0.1:8090" {
		t.Fatalf("loaded office config = %v, %v", settings, err)
	}
	if !strings.HasSuffix(settings.Script, filepath.Join("tools", "rls-doc", "rls_doc.py")) {
		t.Errorf("default script = %q", settings.Script)
	}

	if err := os.WriteFile(path, []byte(`{"office":{"wopiBaseUrl":"http://example.test"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadOfficeConfig(path); err == nil {
		t.Error("non-loopback office host accepted")
	}

	if err := os.WriteFile(path, []byte(`{"office":{"wopiBaseUrl":""}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if empty, err := loadOfficeConfig(path); err != nil || empty != nil {
		t.Fatalf("empty office baseUrl = %v, %v; want nil, nil (no capability)", empty, err)
	}
}

func TestOfficeCreateHandlerWritesThroughTheDocBridge(t *testing.T) {
	writer := &fakeDocWriter{stdout: []byte(`{"status":"created","name":"report.docx","editorUrl":"http://editor/view"}`)}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/office/create",
		strings.NewReader(`{"name":"report.docx","text":"First section"}`))
	officeHandler(writer, "create", nil).ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var result officeWriteResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if !result.OK || result.Status != "created" || result.Name != "report.docx" || result.EditorURL != "http://editor/view" {
		t.Fatalf("result = %+v", result)
	}
	if writer.action != "create" || writer.name != "report.docx" || writer.text != "First section" {
		t.Fatalf("bridge call = %+v", writer)
	}
}

func TestOfficeAppendHandlerValidatesInputAndUsesPathName(t *testing.T) {
	writer := &fakeDocWriter{stdout: []byte(`{"status":"appended","name":"notes.docx"}`)}
	handler := officeHandler(writer, "append", nil)
	for _, tc := range []struct {
		name string
		body string
		code int
	}{
		{"notes.docx", `{"text":"More"}`, http.StatusOK},
		{"../escape.docx", `{"text":"More"}`, http.StatusBadRequest},
		{"notes.txt", `{"text":"More"}`, http.StatusBadRequest},
		{"notes.docx", `{"text":""}`, http.StatusBadRequest},
		{"notes.docx", `not json`, http.StatusBadRequest},
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/office/"+tc.name+"/append", strings.NewReader(tc.body))
		req.SetPathValue("name", tc.name)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != tc.code {
			t.Errorf("name %q body %q: status = %d, want %d (%s)", tc.name, tc.body, rec.Code, tc.code, rec.Body.String())
		}
	}
	methodReq := httptest.NewRequest(http.MethodGet, "/api/office/notes.docx/append", nil)
	methodReq.SetPathValue("name", "notes.docx")
	methodRec := httptest.NewRecorder()
	handler.ServeHTTP(methodRec, methodReq)
	if methodRec.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET status = %d, want 405", methodRec.Code)
	}
}

func TestOfficeHandlerAcceptsMultibyteTextAtRuneLimit(t *testing.T) {
	text := strings.Repeat("文", officeMaxTextRunes) // 60 KB of UTF-8, beyond the old 32 KB cap
	body, err := json.Marshal(officeWriteRequest{Name: "unicode.docx", Text: text})
	if err != nil {
		t.Fatal(err)
	}
	writer := &fakeDocWriter{stdout: []byte(`{"status":"created","name":"unicode.docx"}`)}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/office/create", bytes.NewReader(body))
	officeHandler(writer, "create", nil).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || writer.text != text {
		t.Fatalf("status = %d, body = %s, text length = %d", rec.Code, rec.Body.String(), len([]rune(writer.text)))
	}

	over, err := json.Marshal(officeWriteRequest{Name: "unicode.docx", Text: text + "文"})
	if err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/office/create", bytes.NewReader(over))
	officeHandler(writer, "create", nil).ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("one rune over limit: status = %d, body = %s", rec.Code, rec.Body.String())
	}
}

func TestOfficeHandlerSurfacesLockAndBridgeFailures(t *testing.T) {
	locked := &fakeDocWriter{err: errOfficeLocked}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/office/create", strings.NewReader(`{"name":"locked.docx","text":"x"}`))
	officeHandler(locked, "create", nil).ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("lock status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var result officeWriteResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if !result.Locked || result.OK || result.Error != officeLockMessage {
		t.Fatalf("lock result = %+v", result)
	}

	failed := &fakeDocWriter{err: errors.New("boom")}
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/office/create", strings.NewReader(`{"name":"report.docx","text":"x"}`))
	officeHandler(failed, "create", nil).ServeHTTP(rec, req)
	if rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "bridge detail") {
		t.Fatalf("failure status = %d, body = %s", rec.Code, rec.Body.String())
	}
}

func TestPythonDocWriterUsesStrictArgv(t *testing.T) {
	argsFile := filepath.Join(t.TempDir(), "args.txt")
	script := filepath.Join(t.TempDir(), "fake-python.sh")
	body := "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$ARGS_FILE\"\nprintf '{\"status\":\"created\",\"name\":\"report.docx\"}'\n"
	if err := os.WriteFile(script, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ARGS_FILE", argsFile)
	upstream, err := url.Parse("http://127.0.0.1:8090")
	if err != nil {
		t.Fatal(err)
	}
	writer := pythonDocWriter{settings: &officeSettings{Upstream: upstream, Script: "/repo/tools/rls-doc/rls_doc.py", Python: script}}
	stdout, _, err := writer.Write(context.Background(), "append", "report.docx", "line one; rm -rf /", "")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(stdout), `"created"`) {
		t.Fatalf("stdout = %s", stdout)
	}
	args, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatal(err)
	}
	expected := "/repo/tools/rls-doc/rls_doc.py\n--wopi-url\nhttp://127.0.0.1:8090\nappend\nreport.docx\n--text\nline one; rm -rf /\n"
	if string(args) != expected {
		t.Fatalf("argv = %q, want %q", args, expected)
	}
}

func TestOfficeHandlerAttributesWritesAndPassesSeatToken(t *testing.T) {
	ledger, err := newActivityLedger(filepath.Join(t.TempDir(), "activity.jsonl"), 10)
	if err != nil {
		t.Fatal(err)
	}
	writer := &fakeDocWriter{stdout: []byte(`{"status":"appended","name":"notes.docx","beforeHash":"aaa","afterHash":"bbb"}`)}
	body := `{"text":"More","channel":"visual","actor":{"kind":"ai","id":"assistant","displayName":"OpenCode Assistant","session":"s-9"}}`
	req := httptest.NewRequest(http.MethodPost, "/api/office/notes.docx/append", strings.NewReader(body))
	req.SetPathValue("name", "notes.docx")
	rec := httptest.NewRecorder()
	officeHandler(writer, "append", ledger)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if writer.token != wopiToken("assistant", "notes.docx", "OpenCode Assistant") {
		t.Fatalf("token = %q", writer.token)
	}
	var result officeWriteResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.BeforeHash == nil || *result.BeforeHash != "aaa" || result.AfterHash == nil || *result.AfterHash != "bbb" {
		t.Fatalf("hashes missing from result: %+v", result)
	}
	recent := ledger.Recent(1)
	if len(recent) != 1 {
		t.Fatalf("ledger records = %d", len(recent))
	}
	if recent[0].Actor.Kind != "ai" || recent[0].Actor.Session != "s-9" || recent[0].Channel != "visual" {
		t.Fatalf("record = %+v", recent[0])
	}
	if recent[0].Target.ID != "notes.docx" || recent[0].BeforeHash == nil || *recent[0].BeforeHash != "aaa" {
		t.Fatalf("record target/hashes = %+v", recent[0])
	}
}

func TestOfficeHandlerRejectsInvalidActorButKeepsAttribution(t *testing.T) {
	ledger, err := newActivityLedger(filepath.Join(t.TempDir(), "activity.jsonl"), 10)
	if err != nil {
		t.Fatal(err)
	}
	writer := &fakeDocWriter{stdout: []byte(`{"status":"created","name":"notes.docx"}`)}
	body := `{"name":"notes.docx","text":"x","channel":"unknown","actor":{"kind":"root","id":"bad id!","displayName":""}}`
	req := httptest.NewRequest(http.MethodPost, "/api/office/create", strings.NewReader(body))
	rec := httptest.NewRecorder()
	officeHandler(writer, "create", ledger)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	record := ledger.Recent(1)[0]
	if record.Actor.Kind != "ai" || record.Actor.ID != defaultOfficeActor || record.Channel != "api" ||
		record.Actor.DisplayName != "OpenCode Assistant" {
		t.Fatalf("record = %+v", record)
	}
}
