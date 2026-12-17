package main

import (
	"context"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"
)

// Per-user OpenCode without a sandbox provider: one `opencode serve` process
// per user on the user host, started as that OS account, listening on the
// WireGuard address with a per-user password sealed in the service vault. The
// daemon proxies it exactly like the admin's configured instance.
//
// This is the fallback for `opencode.runtime = "host"`. The sandbox path
// (`vm_runtime.go`, `sbx`) stays available for when a Docker credential exists.

const opencodeHostRuntime = "host"

const (
	opencodeRuntimeDocker  = "docker"
	opencodeRuntimeHost    = "host"
	opencodeRuntimeSandbox = "sandbox"
)

const defaultOpenCodeImage = "rls-ui/opencode:2.5.1"

func (a *authService) opencodeRuntime() string {
	if a.cfg.OpenCodeRuntime == "" {
		return opencodeRuntimeDocker
	}
	return a.cfg.OpenCodeRuntime
}

// ensureUserOpenCode returns the base URL and Basic password of the user's
// instance, starting it when it is not already running. The mutex keeps two
// concurrent requests from starting two processes for one user.
func (a *authService) ensureUserOpenCode(ctx context.Context, user authUser) (string, string, error) {
	if user.Role == roleAdmin {
		return "", "", fmt.Errorf("the admin uses the configured OpenCode instance")
	}
	if a.cfg.Provisioner != "vmfarm" {
		return "", "", fmt.Errorf("per-user OpenCode needs the vmfarm provisioner")
	}
	a.openCodeMu.Lock()
	defer a.openCodeMu.Unlock()

	password, err := a.openCodePassword(ctx, user)
	if err != nil {
		return "", "", err
	}

	switch a.opencodeRuntime() {
	case opencodeRuntimeDocker:
		return a.ensureUserOpenCodeContainer(ctx, user, password)
	case opencodeRuntimeHost:
		return a.ensureUserOpenCodeHost(ctx, user, password)
	}
	return "", "", fmt.Errorf("opencode runtime %q is not available", a.opencodeRuntime())
}

// ensureUserOpenCodeContainer runs one container per user on the user host,
// bind-mounting the user's Home as the workspace and running as their UID.
// Nothing per-user runs on the daemon host.
func (a *authService) ensureUserOpenCodeContainer(ctx context.Context, user authUser, password string) (string, string, error) {
	name := "rls-oc-" + user.Username
	image := a.cfg.OpenCodeImage
	if image == "" {
		image = defaultOpenCodeImage
	}

	// Reuse a running container that still answers on the recorded port.
	if target, ok, _ := a.store.getVMActive(ctx, user.ID); ok && target.Runtime == opencodeRuntimeDocker && target.OpencodePort != 0 {
		if portAlive(a.cfg.HostAddr, target.OpencodePort) {
			return opencodeBaseURL(a.cfg.HostAddr, target.OpencodePort), password, nil
		}
	}

	ids, err := runHostSSH(ctx, a.cfg, "", "id -u "+shellQuote(user.Username)+" && id -g "+shellQuote(user.Username))
	if err != nil {
		return "", "", fmt.Errorf("look up %s on the user host: %w", user.Username, err)
	}
	lines := strings.Fields(strings.TrimSpace(ids))
	if len(lines) < 2 {
		return "", "", fmt.Errorf("unexpected id output for %s: %q", user.Username, ids)
	}
	uid, gid := lines[0], lines[1]

	port, err := a.allocateOpenCodePortFrom(ctx, a.cfg.OpenCodePortMin, a.cfg.OpenCodePortMax)
	if err != nil {
		return "", "", err
	}

	run := fmt.Sprintf(
		"sudo -n docker rm -f %s >/dev/null 2>&1; "+
			"sudo -n docker run -d --name %s --user %s:%s "+
			"-e HOME=/workspace -e OPENCODE_SERVER_PASSWORD=%s "+
			"-v %s:/workspace -w /workspace "+
			"-p %s:%d:4096 --restart no %s",
		shellQuote(name), shellQuote(name), shellQuote(uid), shellQuote(gid),
		shellQuote(password),
		shellQuote(user.WorkspaceRoot),
		shellQuote(a.cfg.HostAddr), port,
		shellQuote(image),
	)
	if _, err := runHostSSH(ctx, a.cfg, "", run); err != nil {
		return "", "", fmt.Errorf("start container for %s: %w", user.Username, err)
	}
	if err := waitForPort(a.cfg.HostAddr, port, 30*time.Second); err != nil {
		return "", "", fmt.Errorf("container for %s did not listen on %d: %w", user.Username, port, err)
	}
	_ = a.store.setVMActive(ctx, user.ID, vmTarget{
		ConnectionID: "docker",
		Runtime:      opencodeRuntimeDocker,
		ExternalName: name,
		State:        "running",
		Detail:       "container on vmfarm",
		OpencodePort: port,
		UpdatedAt:    nowUTC(),
	})
	a.markOpenCodeReady(ctx, user, fmt.Sprintf("container %s on %d", name, port))
	return opencodeBaseURL(a.cfg.HostAddr, port), password, nil
}

// ensureUserOpenCodeHost is the fallback that runs the binary directly as the
// OS account. It exists for hosts without Docker; the default is the container.
func (a *authService) ensureUserOpenCodeHost(ctx context.Context, user authUser, password string) (string, string, error) {
	if a.cfg.Provisioner != "vmfarm" {
		return "", "", fmt.Errorf("per-user OpenCode needs the vmfarm provisioner")
	}

	if target, ok, _ := a.store.getVMActive(ctx, user.ID); ok && target.Runtime == opencodeRuntimeHost && target.OpencodePort != 0 {
		if portAlive(a.cfg.HostAddr, target.OpencodePort) {
			return opencodeBaseURL(a.cfg.HostAddr, target.OpencodePort), password, nil
		}
	}

	port, err := a.allocateOpenCodePortFrom(ctx, a.cfg.OpenCodePortMin, a.cfg.OpenCodePortMax)
	if err != nil {
		return "", "", err
	}
	binary := a.cfg.OpenCodeBin
	if binary == "" {
		binary = "opencode"
	}
	start := fmt.Sprintf(
		"nohup env OPENCODE_SERVER_PASSWORD=%s %s serve --hostname 0.0.0.0 --port %d >/tmp/rls-opencode-%d.log 2>&1 &",
		shellQuote(password), shellQuote(binary), port, port,
	)
	sshCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if _, err := runUserSSH(sshCtx, a.cfg, user, start); err != nil {
		return "", "", fmt.Errorf("start opencode for %s: %w", user.Username, err)
	}
	if err := waitForPort(a.cfg.HostAddr, port, 20*time.Second); err != nil {
		return "", "", fmt.Errorf("opencode for %s did not listen on %d: %w", user.Username, port, err)
	}
	_ = a.store.setVMActive(ctx, user.ID, vmTarget{
		ConnectionID: "host",
		Runtime:      opencodeRuntimeHost,
		ExternalName: "opencode-" + user.Username,
		State:        "running",
		Detail:       "host process",
		OpencodePort: port,
		UpdatedAt:    nowUTC(),
	})
	a.markOpenCodeReady(ctx, user, fmt.Sprintf("host process on %d", port))
	return opencodeBaseURL(a.cfg.HostAddr, port), password, nil
}

func opencodeBaseURL(host string, port int) string {
	return "http://" + net.JoinHostPort(host, strconv.Itoa(port))
}

func portAlive(host string, port int) bool {
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(port)), 400*time.Millisecond)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func waitForPort(host string, port int, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if portAlive(host, port) {
			return nil
		}
		time.Sleep(400 * time.Millisecond)
	}
	return fmt.Errorf("timeout after %s", timeout)
}

func (a *authService) allocateOpenCodePortFrom(ctx context.Context, min, max int) (int, error) {
	if min <= 0 {
		min = 4200
	}
	if max < min {
		max = min + 99
	}
	for port := min; port <= max; port++ {
		if !portAlive(a.cfg.HostAddr, port) {
			return port, nil
		}
	}
	return 0, fmt.Errorf("no free OpenCode port in %d-%d", min, max)
}

// openCodePassword reads or creates the per-user instance password. It never
// leaves the daemon except as the Basic credential on the proxied hop.
func (a *authService) openCodePassword(ctx context.Context, user authUser) (string, error) {
	row, err := a.store.userService(ctx, user.ID, serviceOpenCode)
	if err == nil && row.Credential != "" {
		if password, openErr := a.vault.open(row.Credential); openErr == nil && password != "" {
			return password, nil
		}
	}
	password, err := randomToken(18)
	if err != nil {
		return "", err
	}
	sealed, err := a.vault.seal(password)
	if err != nil {
		return "", err
	}
	row = userService{
		Service:    serviceOpenCode,
		Status:     serviceStatusOnDemand,
		Permission: defaultServicePermission(serviceOpenCode, user.Role),
		Detail:     "host instance",
		Credential: sealed,
		UpdatedAt:  nowUTC(),
	}
	if err := a.store.setUserService(ctx, user.ID, row); err != nil {
		return "", err
	}
	return password, nil
}

func (a *authService) markOpenCodeReady(ctx context.Context, user authUser, detail string) {
	row, err := a.store.userService(ctx, user.ID, serviceOpenCode)
	if err != nil {
		return
	}
	row.Status = serviceStatusReady
	row.Detail = detail
	row.UpdatedAt = nowUTC()
	a.persistService(ctx, user.ID, row)
}
