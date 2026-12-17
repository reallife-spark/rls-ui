package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

func sshIdentity(cfg *AuthConfig, sessionUser authUser) (user string, key string) {
	if sessionUser.Role == roleAdmin {
		return cfg.HostUser, cfg.HostKey
	}
	return sessionUser.Username, filepath.Join(hostKeyDir(cfg), sessionUser.Username)
}

func runUserSSH(ctx context.Context, cfg *AuthConfig, sessionUser authUser, remote string) (string, error) {
	login, key := sshIdentity(cfg, sessionUser)
	if _, err := os.Stat(key); err != nil {
		return "", fmt.Errorf("ssh key missing for %s", login)
	}
	args := []string{
		"-i", key,
		"-p", cfg.HostPort,
		"-o", "BatchMode=yes",
		"-o", "StrictHostKeyChecking=accept-new",
		"-o", "UserKnownHostsFile=" + hostKnownHosts(cfg),
		"-o", "ConnectTimeout=10",
		login + "@" + cfg.HostAddr,
		remote,
	}
	command := exec.CommandContext(ctx, "ssh", args...)
	output, err := command.CombinedOutput()
	if err != nil {
		return string(output), fmt.Errorf("ssh: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return string(output), nil
}

func vmDomainName(username, connectionID string) string {
	raw := "rls-" + strings.ToLower(username) + "-" + strings.TrimPrefix(strings.ToLower(connectionID), "vmc_")
	raw = regexp.MustCompile(`[^a-z0-9-]+`).ReplaceAllString(raw, "-")
	raw = strings.Trim(raw, "-")
	if len(raw) > 63 {
		raw = raw[:63]
	}
	return raw
}

type vmProvisionResult struct {
	Name    string `json:"name"`
	IP      string `json:"ip"`
	VncHost string `json:"vncHost"`
	VncPort int    `json:"vncPort"`
	SSHUser string `json:"sshUser"`
}

func (a *authService) provisionVM(ctx context.Context, sessionUser authUser, connection vmConnection) (vmProvisionResult, error) {
	cpus := connection.CPUs
	if cpus == 0 {
		cpus = 2
	}
	memory := connection.MemoryMB
	if memory == 0 {
		memory = 4096
	}
	command := fmt.Sprintf("sudo -n /usr/local/bin/rls-vm provision %s %s %d %d 20",
		shellQuote(sessionUser.Username), shellQuote(connection.ID), cpus, memory)
	out, err := runHostSSH(ctx, a.cfg, "", command)
	if err != nil {
		return vmProvisionResult{}, err
	}
	var result vmProvisionResult
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "{") && strings.HasSuffix(line, "}") {
			if json.Unmarshal([]byte(line), &result) == nil && result.Name != "" && result.IP != "" {
				break
			}
		}
	}
	if result.Name == "" || result.IP == "" {
		return vmProvisionResult{}, fmt.Errorf("vm provisioner returned no address: %s", strings.TrimSpace(out))
	}
	return result, nil
}

func vmWorkspace(cfg *AuthConfig, sessionUser authUser, connection vmConnection) (string, error) {
	cwd := strings.TrimSpace(connection.Workdir)
	if cwd == "" {
		cwd = sessionUser.WorkspaceRoot
	}
	return ptyAllowedCwd([]RepoConfig{{ID: "home", Root: sessionUser.WorkspaceRoot}}, cwd)
}

func (a *authService) sbxCreate(ctx context.Context, sessionUser authUser, connection vmConnection) (string, error) {
	name := vmSandboxName(sessionUser.Username, connection.ID)
	workspace, err := vmWorkspace(a.cfg, sessionUser, connection)
	if err != nil {
		return "", err
	}
	cpus := connection.CPUs
	if cpus == 0 {
		cpus = 2
	}
	memory := connection.MemoryMB
	if memory == 0 {
		memory = 2048
	}
	if _, err := runUserSSH(ctx, a.cfg, sessionUser, "sbx inspect "+shellQuote(name)); err == nil {
		return name, nil
	}
	// The user signs in once with `sbx login`; the agent defaults to opencode.
	// `run -d` leaves the sandbox running so the published OpenCode port and
	// the terminal stay available after the command returns.
	create := fmt.Sprintf("sbx run -d --name %s --cpus %d --memory %dm opencode %s",
		shellQuote(name), cpus, memory, shellQuote(workspace))
	if _, err := runUserSSH(ctx, a.cfg, sessionUser, create); err != nil {
		return "", err
	}
	return name, nil
}

const opencodeSandboxPort = 4096

// ensureOpenCode starts `opencode serve` inside the sandbox and publishes it on
// the vmfarm WireGuard address so the raxxar daemon can proxy it.
func (a *authService) ensureOpenCode(ctx context.Context, sessionUser authUser, name string) (int, error) {
	start := fmt.Sprintf("sbx exec %s sh -c %s",
		shellQuote(name),
		shellQuote(fmt.Sprintf("nohup opencode serve --hostname 0.0.0.0 --port %d >/tmp/rls-opencode.log 2>&1 &", opencodeSandboxPort)))
	if _, err := runUserSSH(ctx, a.cfg, sessionUser, start); err != nil {
		return 0, err
	}
	port, err := a.allocateOpenCodePort(ctx)
	if err != nil {
		return 0, err
	}
	publish := fmt.Sprintf("sbx port publish %s %s:%d:%d/tcp",
		shellQuote(name), a.cfg.HostAddr, port, opencodeSandboxPort)
	if _, err := runUserSSH(ctx, a.cfg, sessionUser, publish); err != nil {
		return 0, err
	}
	return port, nil
}

func (a *authService) allocateOpenCodePort(ctx context.Context) (int, error) {
	for port := 4200; port <= 4299; port++ {
		conn, err := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", a.cfg.HostAddr, port), 200*time.Millisecond)
		if err != nil {
			return port, nil
		}
		_ = conn.Close()
	}
	return 0, fmt.Errorf("no free OpenCode port")
}

func (a *authService) userOpencodeUpstream(ctx context.Context, sessionUser authUser) (*url.URL, string, error) {
	if sessionUser.Role == roleAdmin {
		return nil, "", fmt.Errorf("admin OpenCode uses the configured upstream")
	}
	if a.opencodeRuntime() != opencodeRuntimeSandbox {
		base, password, err := a.ensureUserOpenCode(ctx, sessionUser)
		if err != nil {
			return nil, "", err
		}
		parsed, err := url.Parse(base)
		return parsed, password, err
	}
	target, active, err := a.store.getVMActive(ctx, sessionUser.ID)
	if err != nil {
		return nil, "", err
	}
	if !active || target.Runtime != "sbx" || target.OpencodePort == 0 {
		return nil, "", fmt.Errorf("connect a Docker sandbox first")
	}
	parsed, err := url.Parse("http://" + net.JoinHostPort(a.cfg.HostAddr, strconv.Itoa(target.OpencodePort)))
	return parsed, "", err
}

func (a *authService) sbxStop(ctx context.Context, sessionUser authUser, name string) error {
	_, err := runUserSSH(ctx, a.cfg, sessionUser, "sbx stop "+shellQuote(name))
	return err
}

func (a *authService) sbxRemove(ctx context.Context, sessionUser authUser, name string) error {
	_, err := runUserSSH(ctx, a.cfg, sessionUser, "sbx rm -f "+shellQuote(name))
	return err
}

func (a *authService) vmConnect(ctx context.Context, sessionUser authUser, connection vmConnection) (vmTarget, error) {
	target := vmTarget{
		ConnectionID: connection.ID,
		Runtime:      connection.Runtime,
		State:        "running",
		UpdatedAt:    time.Now().UTC().Format(time.RFC3339),
	}
	switch connection.Runtime {
	case "sbx":
		if sessionUser.Role == roleAdmin {
			return vmTarget{}, fmt.Errorf("the admin uses the Desktop sandbox; sbx targets are for hosted users")
		}
		name, err := a.sbxCreate(ctx, sessionUser, connection)
		if err != nil {
			return vmTarget{}, err
		}
		target.ExternalName = name
		if port, openErr := a.ensureOpenCode(ctx, sessionUser, name); openErr == nil {
			target.OpencodePort = port
		} else {
			target.Detail = "opencode unavailable: " + openErr.Error()
		}
	case "vnc":
		target.ExternalName = connection.Label
		target.Detail = "display-only"
	case "libvirt":
		result, err := a.provisionVM(ctx, sessionUser, connection)
		if err != nil {
			return vmTarget{}, err
		}
		target.ExternalName = result.Name
		target.VncHost = result.VncHost
		target.VncPort = result.VncPort
		target.SSHHost = result.IP
		target.SSHUser = result.SSHUser
	default:
		return vmTarget{}, fmt.Errorf("unsupported runtime %q", connection.Runtime)
	}
	if err := a.store.setVMActive(ctx, sessionUser.ID, target); err != nil {
		return vmTarget{}, err
	}
	return target, nil
}

func (a *authService) vmDetach(ctx context.Context, sessionUser authUser, target vmTarget) error {
	if target.Runtime == "sbx" && target.ExternalName != "" {
		_ = a.sbxStop(ctx, sessionUser, target.ExternalName)
	}
	if target.Runtime == "libvirt" && target.ExternalName != "" {
		_, _ = runHostSSH(ctx, a.cfg, "", "sudo -n /usr/local/bin/rls-vm stop "+shellQuote(target.ExternalName))
	}
	return a.store.clearVMActive(ctx, sessionUser.ID)
}
