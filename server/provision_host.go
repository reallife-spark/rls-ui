package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type hostProvisionResult struct {
	Slug string `json:"slug"`
	UID  int    `json:"uid"`
	GID  int    `json:"gid"`
	Unit string `json:"unit"`
	Home string `json:"home"`
}

// hostKeyDir keeps per-user private keys out of the workspace and out of git.
func hostKeyDir(cfg *AuthConfig) string {
	return filepath.Join(filepath.Dir(cfg.DBPath), "keys")
}

func hostKnownHosts(cfg *AuthConfig) string {
	return filepath.Join(filepath.Dir(cfg.DBPath), "ssh", "known_hosts")
}

func ensurePrivateDirs(cfg *AuthConfig) error {
	for _, dir := range []string{hostKeyDir(cfg), filepath.Dir(hostKnownHosts(cfg))} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	return nil
}

func generateUserKey(cfg *AuthConfig, slug string) (privatePath, publicKey string, err error) {
	if err := ensurePrivateDirs(cfg); err != nil {
		return "", "", err
	}
	privatePath = filepath.Join(hostKeyDir(cfg), slug)
	_ = os.Remove(privatePath)
	_ = os.Remove(privatePath + ".pub")
	command := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", slug+"@rls-home", "-f", privatePath)
	if output, err := command.CombinedOutput(); err != nil {
		return "", "", fmt.Errorf("ssh-keygen: %w: %s", err, strings.TrimSpace(string(output)))
	}
	if err := os.Chmod(privatePath, 0o600); err != nil {
		return "", "", err
	}
	pub, err := os.ReadFile(privatePath + ".pub")
	if err != nil {
		return "", "", err
	}
	return privatePath, strings.TrimSpace(string(pub)), nil
}

func sshBaseArgs(cfg *AuthConfig) []string {
	return []string{
		"-i", cfg.HostKey,
		"-p", cfg.HostPort,
		"-o", "BatchMode=yes",
		"-o", "StrictHostKeyChecking=accept-new",
		"-o", "UserKnownHostsFile=" + hostKnownHosts(cfg),
		"-o", "ConnectTimeout=10",
		cfg.HostUser + "@" + cfg.HostAddr,
	}
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\\''") + "'"
}

func runHostSSH(ctx context.Context, cfg *AuthConfig, stdin string, remote string) (string, error) {
	args := append(sshBaseArgs(cfg), remote)
	command := exec.CommandContext(ctx, "ssh", args...)
	command.Stdin = strings.NewReader(stdin)
	var stdout, stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr
	if err := command.Run(); err != nil {
		return stdout.String(), fmt.Errorf("ssh: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	return stdout.String(), nil
}

func (a *authService) provisionHostHome(username, displayName string) (privateKey, publicKey string, err error) {
	cfg := a.cfg
	privatePath, publicKey, err := generateUserKey(cfg, username)
	if err != nil {
		return "", "", err
	}
	if err := ensurePrivateDirs(cfg); err != nil {
		return "", "", err
	}
	remotePub := "/tmp/rls-provision-" + username + ".pub"
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	// Write the public key to the host, run the provisioner, then remove it.
	write := fmt.Sprintf("umask 077 && cat > %s", remotePub)
	if _, err := runHostSSH(ctx, cfg, publicKey+"\n", write); err != nil {
		return "", "", err
	}
	defer func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = runHostSSH(cleanupCtx, cfg, "", "rm -f "+remotePub)
	}()

	args := []string{
		"sudo", "-n", "bash", shellQuote(cfg.ProvisionPath),
		"--slug", shellQuote(username),
		"--display", shellQuote(displayName),
		"--pubkey", shellQuote(remotePub),
		"--template", shellQuote(cfg.TemplateRoot),
		"--users-root", shellQuote(cfg.UsersRoot),
	}
	if cfg.OverlayRoot != "" {
		args = append(args, "--overlay", shellQuote(cfg.OverlayRoot))
	}
	if cfg.SharedSkills != "" {
		args = append(args, "--shared-skills", shellQuote(cfg.SharedSkills))
	}
	if cfg.SkipNFS {
		args = append(args, "--skip-nfs")
	} else if cfg.NFSClient != "" {
		args = append(args, "--nfs-client", shellQuote(cfg.NFSClient))
	}
	if cfg.SkipKVM {
		args = append(args, "--skip-kvm")
	}
	out, err := runHostSSH(ctx, cfg, "", strings.Join(args, " "))
	if err != nil {
		a.cleanupHostUser(username)
		return "", "", err
	}
	var result hostProvisionResult
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "{") && strings.HasSuffix(line, "}") {
			if jsonErr := json.Unmarshal([]byte(line), &result); jsonErr == nil {
				break
			}
		}
	}
	if result.Slug == "" || result.Home == "" {
		a.cleanupHostUser(username)
		return "", "", fmt.Errorf("provisioner returned no workspace: %s", strings.TrimSpace(out))
	}
	return privatePath, publicKey, nil
}

// cleanupHostUser is best-effort rollback after a failed provisioning step.
func (a *authService) cleanupHostUser(username string) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_, _ = runHostSSH(ctx, a.cfg, "", "sudo -n userdel -r "+username+" >/dev/null 2>&1 || true")
}
