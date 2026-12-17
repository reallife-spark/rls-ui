package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/coder/websocket"
	"github.com/creack/pty"
)

// F05 bridges a real shell over WS /ws/pty. Terminal payloads travel as base64
// JSON strings so ANSI escapes and arbitrary bytes survive the text frame.
const (
	ptyMaxFrame  = 1 << 20
	ptyMaxOSC    = 512
	ptyReadSize  = 32 << 10
	ptyOutBuffer = 128
)

type ptyClientMessage struct {
	Type string `json:"type"`
	Data string `json:"data,omitempty"`
	Cols uint16 `json:"cols,omitempty"`
	Rows uint16 `json:"rows,omitempty"`
	Cwd  string `json:"cwd,omitempty"`
}

type ptyServerMessage struct {
	Type  string `json:"type"`
	Data  string `json:"data,omitempty"`
	Cwd   string `json:"cwd,omitempty"`
	Error string `json:"error,omitempty"`
	Code  int    `json:"code,omitempty"`
}

func writePTYMessage(ctx context.Context, conn *websocket.Conn, message ptyServerMessage) error {
	encoded, err := json.Marshal(message)
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, encoded)
}

// resolveExisting resolves symlinks when the path exists, otherwise returns
// the cleaned path. Both candidate and repo roots are resolved before the
// containment check so a symlink inside a repo cannot point to an outside dir.
func resolveExisting(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved
	}
	return filepath.Clean(path)
}

// ptyAllowedCwd validates that a requested cwd starts inside a configured repo
// root. It reuses expandRoot so a seeded "~" path is accepted on the default
// boot path. This is an initial-path/UI guard, not a jail: the spawned shell is
// same-user and can still cd anywhere; see ADR 0016.
func ptyAllowedCwd(repos []RepoConfig, requested string) (string, error) {
	requested = strings.TrimSpace(requested)
	if requested == "" {
		return "", errors.New("missing cwd")
	}
	abs, err := expandRoot(requested)
	if err != nil {
		return "", fmt.Errorf("invalid cwd %q: %w", requested, err)
	}
	abs = resolveExisting(abs)
	for _, repo := range repos {
		root, err := expandRoot(repo.Root)
		if err != nil {
			continue
		}
		root = resolveExisting(root)
		if abs == root || strings.HasPrefix(abs, root+string(os.PathSeparator)) {
			return abs, nil
		}
	}
	return "", fmt.Errorf("cwd %q is outside the configured repos", requested)
}

// osc7Scanner extracts file:// paths from the shell's OSC 7 prompt hook.
type osc7Scanner struct {
	pending []byte
}

const osc7Prefix = "\x1b]7;"

func (scanner *osc7Scanner) feed(chunk []byte) []string {
	data := append(scanner.pending, chunk...)
	scanner.pending = nil
	var found []string
	for {
		start := bytes.Index(data, []byte(osc7Prefix))
		if start < 0 {
			scanner.remember(data)
			return found
		}
		rest := data[start+len(osc7Prefix):]
		bel := bytes.IndexByte(rest, '\a')
		st := bytes.Index(rest, []byte("\x1b\\"))
		end, skip := -1, 0
		switch {
		case bel >= 0 && (st < 0 || bel <= st):
			end, skip = bel, 1
		case st >= 0:
			end, skip = st, 2
		}
		if end < 0 {
			scanner.remember(append([]byte(osc7Prefix), rest...))
			return found
		}
		if path := osc7Path(string(rest[:end])); path != "" {
			found = append(found, path)
		}
		data = rest[end+skip:]
	}
}

func (scanner *osc7Scanner) remember(data []byte) {
	if len(data) > ptyMaxOSC {
		data = data[len(data)-ptyMaxOSC:]
	}
	scanner.pending = append(scanner.pending[:0], data...)
}

func osc7Path(payload string) string {
	parsed, err := url.Parse(payload)
	if err != nil || parsed.Scheme != "file" || parsed.Path == "" {
		return ""
	}
	return parsed.Path
}

// bash is required because the OSC 7 prompt hook relies on PROMPT_COMMAND.
func ptyShell() (string, error) {
	return exec.LookPath("bash")
}

// PtyConfig is the optional shell identity for /ws/pty. The daemon may run as
// root for privileged listeners, but the interactive shell should not.
type PtyConfig struct {
	User string `json:"user"`
}

// loadPtyConfig reads only the pty section. An empty user keeps the daemon's
// own identity, which is the pre-existing behaviour.
func loadPtyConfig(path string) (*PtyConfig, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var raw struct {
		Pty PtyConfig `json:"pty"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	cfg := raw.Pty
	cfg.User = strings.TrimSpace(cfg.User)
	if cfg.User == "" {
		return nil, nil
	}
	if _, err := user.Lookup(cfg.User); err != nil {
		return nil, fmt.Errorf("pty.user %q: %w", cfg.User, err)
	}
	return &cfg, nil
}

// resolvePtyUser turns the configured name into a concrete account. The caller
// passes nil when no shell identity is configured.
func resolvePtyUser(cfg *PtyConfig) (*user.User, error) {
	if cfg == nil || strings.TrimSpace(cfg.User) == "" {
		return nil, nil
	}
	account, err := user.Lookup(cfg.User)
	if err != nil {
		return nil, fmt.Errorf("pty.user %q: %w", cfg.User, err)
	}
	return account, nil
}

// applyPtyIdentity drops the shell to the configured account and replaces the
// inherited HOME/USER/LOGNAME so ssh and git read that account's config. A
// non-root daemon may only "switch" to its own uid; anything else is an error
// rather than a silently root-owned shell.
func applyPtyIdentity(command *exec.Cmd, account *user.User) error {
	if account == nil {
		return nil
	}
	uid, err := strconv.ParseUint(account.Uid, 10, 32)
	if err != nil {
		return fmt.Errorf("pty.user %q has an invalid uid %q", account.Username, account.Uid)
	}
	gid, err := strconv.ParseUint(account.Gid, 10, 32)
	if err != nil {
		return fmt.Errorf("pty.user %q has an invalid gid %q", account.Username, account.Gid)
	}
	if os.Geteuid() == 0 {
		groupIDs, err := account.GroupIds()
		if err != nil {
			return fmt.Errorf("pty.user %q groups: %w", account.Username, err)
		}
		groups := make([]uint32, 0, len(groupIDs))
		for _, raw := range groupIDs {
			value, err := strconv.ParseUint(raw, 10, 32)
			if err != nil {
				return fmt.Errorf("pty.user %q has an invalid group id %q", account.Username, raw)
			}
			groups = append(groups, uint32(value))
		}
		command.SysProcAttr = &syscall.SysProcAttr{
			Credential: &syscall.Credential{Uid: uint32(uid), Gid: uint32(gid), Groups: groups},
		}
	} else if uint32(os.Geteuid()) != uint32(uid) {
		return fmt.Errorf("cannot start the pty shell as %s without root", account.Username)
	}
	env := make([]string, 0, len(command.Env)+3)
	for _, entry := range command.Env {
		if strings.HasPrefix(entry, "HOME=") || strings.HasPrefix(entry, "USER=") ||
			strings.HasPrefix(entry, "LOGNAME=") || strings.HasPrefix(entry, "SHELL=") {
			continue
		}
		env = append(env, entry)
	}
	command.Env = append(env, "HOME="+account.HomeDir, "USER="+account.Username, "LOGNAME="+account.Username)
	return nil
}

// ptyWSHandler owns one shell per connection. The browser sends resize/data;
// the daemon multiplexes PTY output and OSC 7 cwd changes back to one writer.
func ptyWSHandler(repos []RepoConfig, shellUser *user.User) http.HandlerFunc {
	return ptyWSHandlerFor(staticRepos(repos), "", shellUser)
}

// ptyTarget is one shell process: either the local shell or an ssh transport
// whose remote command owns the user session.
type ptyTarget struct {
	Shell string
	Args  []string
	Dir   string
	User  *user.User
	Env   []string
	Cwd   string
}

type ptyTargetBuilder func(r *http.Request, start ptyClientMessage) (*ptyTarget, error)

func localPtyTarget(resolve repoResolver, shellUser *user.User) ptyTargetBuilder {
	return func(_ *http.Request, start ptyClientMessage) (*ptyTarget, error) {
		cwd, err := ptyAllowedCwd(resolve(nil), start.Cwd)
		if err != nil {
			return nil, err
		}
		shell, err := ptyShell()
		if err != nil {
			return nil, fmt.Errorf("no shell available")
		}
		return &ptyTarget{
			Shell: shell,
			Args:  []string{"--noprofile", "--norc", "-i"},
			Dir:   cwd,
			User:  shellUser,
			Env: []string{
				"TERM=xterm-256color",
				"PROMPT_COMMAND=printf '\\033]7;file://%s\\007' \"$PWD\"",
				"PS1=\\u@rls:\\w\\$ ",
			},
			Cwd: cwd,
		}, nil
	}
}

func ptyWSHandlerFor(resolve repoResolver, trustedOrigin string, shellUser *user.User) http.HandlerFunc {
	return ptyWSHandlerBuilder(resolve, trustedOrigin, localPtyTarget(resolve, shellUser))
}

func ptyWSHandlerBuilder(resolve repoResolver, trustedOrigin string, build ptyTargetBuilder) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !wsOriginAllowed(r, trustedOrigin) {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		conn, err := websocket.Accept(w, r, wsAcceptOptions(r, trustedOrigin))
		if err != nil {
			return
		}
		conn.SetReadLimit(ptyMaxFrame)
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		defer conn.Close(websocket.StatusNormalClosure, "bye")

		readCtx, readCancel := context.WithTimeout(ctx, 10*time.Second)
		_, payload, err := conn.Read(readCtx)
		readCancel()
		if err != nil {
			return
		}
		var start ptyClientMessage
		if err := json.Unmarshal(payload, &start); err != nil || start.Type != "start" {
			_ = writePTYMessage(ctx, conn, ptyServerMessage{Error: "expected a start message"})
			return
		}
		target, err := build(r, start)
		if err != nil {
			_ = writePTYMessage(ctx, conn, ptyServerMessage{Error: err.Error()})
			return
		}
		cwd := target.Cwd
		command := exec.CommandContext(ctx, target.Shell, target.Args...)
		command.Dir = target.Dir
		command.Env = append(os.Environ(), target.Env...)
		if err := applyPtyIdentity(command, target.User); err != nil {
			_ = writePTYMessage(ctx, conn, ptyServerMessage{Error: err.Error()})
			return
		}
		cols, rows := start.Cols, start.Rows
		if cols == 0 || rows == 0 {
			cols, rows = 80, 24
		}
		ptmx, err := pty.StartWithSize(command, &pty.Winsize{Cols: cols, Rows: rows})
		if err != nil {
			_ = writePTYMessage(ctx, conn, ptyServerMessage{Error: "start shell failed: " + err.Error()})
			return
		}
		defer ptmx.Close()

		outbound := make(chan ptyServerMessage, ptyOutBuffer)
		// enqueue never blocks forever if the writer exits on a broken connection
		// while the shell is still producing output.
		enqueue := func(message ptyServerMessage) {
			select {
			case outbound <- message:
			case <-ctx.Done():
			}
		}
		// One goroutine owns conn.Write. It cancels the session if the connection
		// breaks, so the read loop unblocks and the shell is reaped. When the
		// reader closes outbound after the exit frame, that frame is written
		// before the context is cancelled.
		go func() {
			defer cancel()
			for {
				select {
				case message, ok := <-outbound:
					if !ok {
						return
					}
					if err := writePTYMessage(ctx, conn, message); err != nil {
						return
					}
				case <-ctx.Done():
					return
				}
			}
		}()
		enqueue(ptyServerMessage{Type: "ready", Cwd: cwd})

		go func() {
			scanner := &osc7Scanner{}
			buffer := make([]byte, ptyReadSize)
			for {
				count, readErr := ptmx.Read(buffer)
				if count > 0 {
					enqueue(ptyServerMessage{Type: "data", Data: base64.StdEncoding.EncodeToString(buffer[:count])})
					for _, path := range scanner.feed(buffer[:count]) {
						if allowed, err := ptyAllowedCwd(resolve(r), path); err == nil {
							enqueue(ptyServerMessage{Type: "cwd", Cwd: allowed})
						}
					}
				}
				if readErr != nil {
					break
				}
			}
			// Reap the shell so its exit status is available even when CommandContext
			// killed it on cancellation.
			_ = command.Wait()
			code := 0
			if command.ProcessState != nil {
				code = command.ProcessState.ExitCode()
			}
			enqueue(ptyServerMessage{Type: "exit", Code: code})
			close(outbound)
		}()

		for {
			_, payload, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var message ptyClientMessage
			if err := json.Unmarshal(payload, &message); err != nil {
				continue
			}
			switch message.Type {
			case "data":
				raw, err := base64.StdEncoding.DecodeString(message.Data)
				if err == nil && len(raw) > 0 {
					if _, err := ptmx.Write(raw); err != nil {
						return
					}
				}
			case "resize":
				if message.Cols > 0 && message.Cols <= 500 && message.Rows > 0 && message.Rows <= 500 {
					_ = pty.Setsize(ptmx, &pty.Winsize{Cols: message.Cols, Rows: message.Rows})
				}
			}
		}
	}
}
