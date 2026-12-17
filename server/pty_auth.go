package main

import (
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
)

// ptyWSHandler routes the PTY by role: admins keep the local shell, regular
// users get an SSH session on the user host with their provisioned key.
func (a *authService) ptyWSHandler(trustedOrigin string, adminRepos []RepoConfig, shellUser *user.User) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sessionUser, ok := userFromRequest(r)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
			return
		}
		if sessionUser.Role == roleAdmin {
			ptyWSHandlerFor(staticRepos(adminRepos), trustedOrigin, shellUser).ServeHTTP(w, r)
			return
		}
		repo := RepoConfig{ID: "home", Label: sessionUser.DisplayName + " Home", Root: sessionUser.WorkspaceRoot}
		build := func(req *http.Request, start ptyClientMessage) (*ptyTarget, error) {
			return a.userHostTarget(req, sessionUser, start)
		}
		ptyWSHandlerBuilder(staticRepos([]RepoConfig{repo}), trustedOrigin, build).ServeHTTP(w, r)
	}
}

func (a *authService) userHostTarget(r *http.Request, sessionUser authUser, start ptyClientMessage) (*ptyTarget, error) {
	if a.cfg.Provisioner != "vmfarm" {
		return nil, fmt.Errorf("host shell is only available for hosted users")
	}
	active, hasActive, _ := a.store.getVMActive(r.Context(), sessionUser.ID)
	if hasActive {
		switch active.Runtime {
		case "vnc":
			return nil, fmt.Errorf("this target is display-only; use the VM view")
		case "libvirt":
			// The VM path is built below with the daemon key and vmfarm jump.
		}
	}
	key := filepath.Join(hostKeyDir(a.cfg), sessionUser.Username)
	if _, err := os.Stat(key); err != nil {
		return nil, fmt.Errorf("host shell key is missing for %s", sessionUser.Username)
	}
	cwd := strings.TrimSpace(start.Cwd)
	if cwd == "" {
		cwd = sessionUser.WorkspaceRoot
	}
	allowed, err := ptyAllowedCwd([]RepoConfig{{ID: "home", Root: sessionUser.WorkspaceRoot}}, cwd)
	if err != nil {
		return nil, err
	}
	sshPath, err := exec.LookPath("ssh")
	if err != nil {
		return nil, fmt.Errorf("ssh binary unavailable")
	}
	if hasActive && active.Runtime == "libvirt" {
		if active.SSHHost == "" || active.SSHUser == "" {
			return nil, fmt.Errorf("the VM address is not ready yet")
		}
		proxy := fmt.Sprintf(
			"ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=%s -i %s -W %%h:%%p %s@%s",
			hostKnownHosts(a.cfg), a.cfg.HostKey, a.cfg.HostUser, a.cfg.HostAddr,
		)
		args := []string{
			"-tt",
			"-i", a.cfg.HostKey,
			"-o", "ProxyCommand=" + proxy,
			"-o", "BatchMode=yes",
			"-o", "StrictHostKeyChecking=accept-new",
			"-o", "UserKnownHostsFile=" + hostKnownHosts(a.cfg),
			"-o", "ConnectTimeout=10",
			active.SSHUser + "@" + active.SSHHost,
			"cd /workspace && exec bash -l",
		}
		return &ptyTarget{Shell: sshPath, Args: args, Cwd: "/workspace"}, nil
	}
	remote := "cd " + shellQuote(allowed) + " && exec bash -l"
	if hasActive && active.Runtime == "sbx" && active.ExternalName != "" {
		remote = "sbx exec -it -w " + shellQuote(allowed) + " " + shellQuote(active.ExternalName) + " bash -l"
	}
	args := []string{
		"-tt",
		"-i", key,
		"-p", a.cfg.HostPort,
		"-o", "BatchMode=yes",
		"-o", "StrictHostKeyChecking=accept-new",
		"-o", "UserKnownHostsFile=" + hostKnownHosts(a.cfg),
		"-o", "ConnectTimeout=10",
		sessionUser.Username + "@" + a.cfg.HostAddr,
		remote,
	}
	return &ptyTarget{Shell: sshPath, Args: args, Cwd: allowed}, nil
}
