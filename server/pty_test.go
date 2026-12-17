package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestPtyAllowedCwdStaysInsideConfiguredRepos(t *testing.T) {
	root := t.TempDir()
	repos := []RepoConfig{{ID: "fixture", Root: root}}
	allowed, err := ptyAllowedCwd(repos, filepath.Join(root, "nested"))
	if err != nil || allowed != filepath.Join(root, "nested") {
		t.Fatalf("nested cwd = %q, %v", allowed, err)
	}
	if _, err := ptyAllowedCwd(repos, ""); err == nil {
		t.Error("empty cwd accepted")
	}
	if _, err := ptyAllowedCwd(repos, "/etc"); err == nil {
		t.Error("cwd outside the configured repos accepted")
	}
	// A sibling with the same prefix must not pass the containment check.
	if _, err := ptyAllowedCwd(repos, root+"-other"); err == nil {
		t.Error("prefix-sibling cwd accepted")
	}
}

func TestPtyAllowedCwdExpandsTilde(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	nested := filepath.Join(home, "nested")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	repos := []RepoConfig{{ID: "fixture", Root: "~"}}
	allowed, err := ptyAllowedCwd(repos, "~/nested")
	if err != nil || allowed != nested {
		t.Fatalf("tilde cwd = %q, %v; want %q", allowed, err, nested)
	}
}

func TestPtyAllowedCwdResolvesSymlinkEscape(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	link := filepath.Join(root, "link")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	repos := []RepoConfig{{ID: "fixture", Root: root}}
	if _, err := ptyAllowedCwd(repos, link); err == nil {
		t.Error("symlink escaping the repo root accepted")
	}
}

func TestOSC7ScannerHandlesChunksAndBothTerminators(t *testing.T) {
	scanner := &osc7Scanner{}
	got := append([]string{}, scanner.feed([]byte("prompt \x1b]7;file://host/tmp"))...)
	if len(got) != 0 {
		t.Fatalf("partial sequence produced %v", got)
	}
	got = append(got, scanner.feed([]byte("/repo\a more \x1b]7;file://host/second\x1b\\ tail"))...)
	if len(got) != 2 || got[0] != "/tmp/repo" || got[1] != "/second" {
		t.Fatalf("paths = %v", got)
	}
}

func TestLoadPtyConfigValidatesUser(t *testing.T) {
	path := filepath.Join(t.TempDir(), "daemon.json")
	if err := os.WriteFile(path, []byte(`{"pty":{"user":"raxxar"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadPtyConfig(path)
	if err != nil || cfg == nil || cfg.User != "raxxar" {
		t.Fatalf("loadPtyConfig = %+v, %v", cfg, err)
	}
	if err := os.WriteFile(path, []byte(`{"pty":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if cfg, err := loadPtyConfig(path); err != nil || cfg != nil {
		t.Fatalf("empty pty config = %+v, %v; want nil, nil", cfg, err)
	}
	if err := os.WriteFile(path, []byte(`{"pty":{"user":"rls-no-such-user"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadPtyConfig(path); err == nil {
		t.Error("unknown pty.user accepted")
	}
}

func TestApplyPtyIdentityReplacesHomeAndUser(t *testing.T) {
	account, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	command := exec.Command("true")
	command.Env = []string{"HOME=/root", "USER=root", "LOGNAME=root", "PATH=/usr/bin"}
	if err := applyPtyIdentity(command, account); err != nil {
		t.Fatal(err)
	}
	env := strings.Join(command.Env, "\n")
	for _, entry := range []string{"HOME=" + account.HomeDir, "USER=" + account.Username, "LOGNAME=" + account.Username} {
		if !strings.Contains(env, entry) {
			t.Errorf("env missing %q: %v", entry, command.Env)
		}
	}
	if strings.Contains(env, "HOME=/root") || strings.Contains(env, "USER=root") {
		t.Errorf("root identity survived: %v", command.Env)
	}
	if os.Geteuid() == 0 {
		if command.SysProcAttr == nil || command.SysProcAttr.Credential == nil {
			t.Fatal("root daemon did not set a credential")
		}
		if command.SysProcAttr.Credential.Uid != uint32(os.Geteuid()) {
			t.Errorf("credential uid = %d, want %d", command.SysProcAttr.Credential.Uid, os.Geteuid())
		}
	}
}

func TestPtyWebSocketRunsARealShellAndTracksCwd(t *testing.T) {
	root := t.TempDir()
	sub := filepath.Join(root, "sub")
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(ptyWSHandler([]RepoConfig{{ID: "fixture", Root: root}}, nil))
	defer server.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/ws/pty", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "bye")

	send := func(message ptyClientMessage) {
		payload, err := json.Marshal(message)
		if err != nil {
			t.Fatal(err)
		}
		if err := conn.Write(ctx, websocket.MessageText, payload); err != nil {
			t.Fatal(err)
		}
	}
	send(ptyClientMessage{Type: "start", Cwd: root, Cols: 100, Rows: 30})

	// The command carries "HI_%s" and "MARKER" separately; only a real printf
	// execution can emit the contiguous "HI_MARKER" token. The OSC 7 cwd frame
	// (not PS1's "$"/"#", which depends on uid) signals that bash is at a prompt.
	const token = "HI_MARKER"
	command := "printf 'HI_%s\\n' MARKER\n"
	var output strings.Builder
	var cwd string
	sentCommand := false
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) && (!strings.Contains(output.String(), token) || cwd == "") {
		_, payload, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("read PTY: %v", err)
		}
		var message ptyServerMessage
		if err := json.Unmarshal(payload, &message); err != nil {
			t.Fatalf("decode PTY message: %v", err)
		}
		switch message.Type {
		case "data":
			raw, err := base64.StdEncoding.DecodeString(message.Data)
			if err != nil {
				t.Fatal(err)
			}
			output.Write(raw)
		case "cwd":
			if cwd == "" {
				cwd = message.Cwd
			}
			if !sentCommand {
				sentCommand = true
				send(ptyClientMessage{Type: "data", Data: base64.StdEncoding.EncodeToString([]byte(command))})
			}
		case "error":
			t.Fatalf("PTY error: %s", message.Error)
		}
	}
	if !strings.Contains(output.String(), token) {
		t.Fatalf("shell did not execute the printf command: %q", output.String())
	}
	if cwd != root {
		t.Fatalf("initial cwd = %q, want %q", cwd, root)
	}

	send(ptyClientMessage{Type: "resize", Cols: 120, Rows: 40})
	send(ptyClientMessage{Type: "data", Data: base64.StdEncoding.EncodeToString([]byte("cd sub\n"))})
	cwd = ""
	deadline = time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) && cwd != sub {
		_, payload, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("read after cd: %v", err)
		}
		var message ptyServerMessage
		if err := json.Unmarshal(payload, &message); err != nil {
			t.Fatal(err)
		}
		// The prompt that follows a resize can repeat the old cwd; ignore it.
		if message.Type == "cwd" && message.Cwd != root {
			cwd = message.Cwd
		}
	}
	if cwd != sub {
		t.Fatalf("cwd after cd = %q, want %q", cwd, sub)
	}

	// The exit frame must reach the client before the connection is torn down.
	send(ptyClientMessage{Type: "data", Data: base64.StdEncoding.EncodeToString([]byte("exit\n"))})
	deadline = time.Now().Add(5 * time.Second)
	gotExit := false
	for time.Now().Before(deadline) && !gotExit {
		_, payload, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("read exit frame: %v", err)
		}
		var message ptyServerMessage
		if err := json.Unmarshal(payload, &message); err != nil {
			t.Fatal(err)
		}
		gotExit = message.Type == "exit"
	}
	if !gotExit {
		t.Error("exit frame was not delivered before the connection closed")
	}
}

func TestPtyHandlerRefusesNonLoopbackOrigin(t *testing.T) {
	server := httptest.NewServer(ptyWSHandler(nil, nil))
	defer server.Close()
	req, err := http.NewRequest(http.MethodGet, server.URL+"/ws/pty", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", "https://example.test")
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", response.StatusCode)
	}
}
