package main

import (
	"context"
	"database/sql"
	"fmt"
	"regexp"
	"strings"
	"time"
)

type vmConnection struct {
	ID         string `json:"id"`
	UserID     string `json:"-"`
	Label      string `json:"label"`
	Kind       string `json:"kind"`
	Runtime    string `json:"runtime"`
	Purpose    string `json:"purpose"`
	Workdir    string `json:"workdir"`
	CPUs       int    `json:"cpus"`
	MemoryMB   int    `json:"memoryMb"`
	Image      string `json:"image"`
	SSHHost    string `json:"sshHost"`
	SSHPort    int    `json:"sshPort"`
	SSHUser    string `json:"sshUser"`
	VNCHost    string `json:"vncHost"`
	VNCPort    int    `json:"vncPort"`
	CreatedAt  string `json:"createdAt"`
	LastUsedAt string `json:"lastUsedAt"`
}

type vmTarget struct {
	ConnectionID string `json:"connectionId"`
	Runtime      string `json:"runtime"`
	ExternalName string `json:"externalName"`
	State        string `json:"state"`
	Detail       string `json:"detail"`
	OpencodePort int    `json:"opencodePort"`
	VncHost      string `json:"vncHost"`
	VncPort      int    `json:"vncPort"`
	SSHHost      string `json:"sshHost"`
	SSHUser      string `json:"sshUser"`
	UpdatedAt    string `json:"updatedAt"`
}

var vmConnectionIDPattern = regexp.MustCompile(`^vmc_[A-Za-z0-9_-]{6,40}$`)

func (s *authStore) createVMConnection(ctx context.Context, connection vmConnection) (vmConnection, error) {
	connection.Label = strings.TrimSpace(connection.Label)
	connection.Kind = strings.TrimSpace(strings.ToLower(connection.Kind))
	connection.Runtime = strings.TrimSpace(strings.ToLower(connection.Runtime))
	connection.Purpose = strings.TrimSpace(connection.Purpose)
	connection.Workdir = strings.TrimSpace(connection.Workdir)
	if connection.Label == "" || len(connection.Label) > 64 {
		return vmConnection{}, fmt.Errorf("label must be 1-64 characters")
	}
	if connection.Kind != "docker" && connection.Kind != "vm" && connection.Kind != "vnc" {
		return vmConnection{}, fmt.Errorf("kind must be docker, vm or vnc")
	}
	if connection.Runtime == "" {
		switch connection.Kind {
		case "docker":
			connection.Runtime = "sbx"
		case "vm":
			connection.Runtime = "libvirt"
		default:
			connection.Runtime = "vnc"
		}
	}
	if connection.CPUs < 0 || connection.CPUs > 16 {
		return vmConnection{}, fmt.Errorf("cpus must be 0-16")
	}
	if connection.MemoryMB < 0 || connection.MemoryMB > 65536 {
		return vmConnection{}, fmt.Errorf("memoryMb must be 0-65536")
	}
	if connection.ID == "" {
		id, err := randomID("vmc_")
		if err != nil {
			return vmConnection{}, err
		}
		connection.ID = id
		connection.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	if connection.CreatedAt == "" {
		connection.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO vm_connections (id, user_id, label, kind, runtime, purpose, workdir, cpus, memory_mb, image, ssh_host, ssh_port, ssh_user, vnc_host, vnc_port, created_at, last_used_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		connection.ID, connection.UserID, connection.Label, connection.Kind, connection.Runtime, connection.Purpose,
		connection.Workdir, connection.CPUs, connection.MemoryMB, connection.Image, connection.SSHHost, connection.SSHPort,
		connection.SSHUser, connection.VNCHost, connection.VNCPort, connection.CreatedAt, connection.LastUsedAt,
	)
	return connection, err
}

func (s *authStore) updateVMConnection(ctx context.Context, connection vmConnection) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE vm_connections SET label = ?, kind = ?, runtime = ?, purpose = ?, workdir = ?, cpus = ?, memory_mb = ?, image = ?, ssh_host = ?, ssh_port = ?, ssh_user = ?, vnc_host = ?, vnc_port = ?
		WHERE id = ? AND user_id = ?`,
		connection.Label, connection.Kind, connection.Runtime, connection.Purpose, connection.Workdir, connection.CPUs,
		connection.MemoryMB, connection.Image, connection.SSHHost, connection.SSHPort, connection.SSHUser,
		connection.VNCHost, connection.VNCPort, connection.ID, connection.UserID,
	)
	return err
}

func (s *authStore) listVMConnections(ctx context.Context, userID string) ([]vmConnection, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, user_id, label, kind, runtime, purpose, workdir, cpus, memory_mb, image, ssh_host, ssh_port, ssh_user, vnc_host, vnc_port, created_at, last_used_at
		FROM vm_connections WHERE user_id = ? ORDER BY created_at ASC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []vmConnection{}
	for rows.Next() {
		var c vmConnection
		if err := rows.Scan(&c.ID, &c.UserID, &c.Label, &c.Kind, &c.Runtime, &c.Purpose, &c.Workdir, &c.CPUs,
			&c.MemoryMB, &c.Image, &c.SSHHost, &c.SSHPort, &c.SSHUser, &c.VNCHost, &c.VNCPort, &c.CreatedAt, &c.LastUsedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *authStore) getVMConnection(ctx context.Context, userID, id string) (vmConnection, error) {
	var c vmConnection
	err := s.db.QueryRowContext(ctx, `
		SELECT id, user_id, label, kind, runtime, purpose, workdir, cpus, memory_mb, image, ssh_host, ssh_port, ssh_user, vnc_host, vnc_port, created_at, last_used_at
		FROM vm_connections WHERE id = ? AND user_id = ?`, id, userID).Scan(
		&c.ID, &c.UserID, &c.Label, &c.Kind, &c.Runtime, &c.Purpose, &c.Workdir, &c.CPUs, &c.MemoryMB, &c.Image,
		&c.SSHHost, &c.SSHPort, &c.SSHUser, &c.VNCHost, &c.VNCPort, &c.CreatedAt, &c.LastUsedAt)
	return c, err
}

func (s *authStore) deleteVMConnection(ctx context.Context, userID, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM vm_connections WHERE id = ? AND user_id = ?`, id, userID)
	return err
}

func (s *authStore) setVMActive(ctx context.Context, userID string, target vmTarget) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO vm_targets (user_id, connection_id, runtime, external_name, state, detail, opencode_port, vnc_host, vnc_port, ssh_host, ssh_user, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET connection_id=excluded.connection_id, runtime=excluded.runtime,
			external_name=excluded.external_name, state=excluded.state, detail=excluded.detail,
			opencode_port=excluded.opencode_port, vnc_host=excluded.vnc_host, vnc_port=excluded.vnc_port,
			ssh_host=excluded.ssh_host, ssh_user=excluded.ssh_user, updated_at=excluded.updated_at`,
		userID, target.ConnectionID, target.Runtime, target.ExternalName, target.State, target.Detail, target.OpencodePort,
		target.VncHost, target.VncPort, target.SSHHost, target.SSHUser, target.UpdatedAt)
	return err
}

func (s *authStore) getVMActive(ctx context.Context, userID string) (vmTarget, bool, error) {
	var target vmTarget
	err := s.db.QueryRowContext(ctx, `
		SELECT connection_id, runtime, external_name, state, detail, opencode_port, vnc_host, vnc_port, ssh_host, ssh_user, updated_at FROM vm_targets WHERE user_id = ?`, userID).Scan(
		&target.ConnectionID, &target.Runtime, &target.ExternalName, &target.State, &target.Detail, &target.OpencodePort,
		&target.VncHost, &target.VncPort, &target.SSHHost, &target.SSHUser, &target.UpdatedAt)
	if err == sql.ErrNoRows {
		return vmTarget{}, false, nil
	}
	return target, err == nil, err
}

func (s *authStore) clearVMActive(ctx context.Context, userID string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM vm_targets WHERE user_id = ?`, userID)
	return err
}

func vmSandboxName(username, connectionID string) string {
	raw := "rls-" + strings.ToLower(username) + "-" + strings.ToLower(strings.TrimPrefix(connectionID, "vmc_"))
	raw = regexp.MustCompile(`[^a-z0-9.-]+`).ReplaceAllString(raw, "-")
	raw = strings.Trim(raw, "-.")
	if len(raw) > 63 {
		raw = raw[:63]
	}
	return raw
}
