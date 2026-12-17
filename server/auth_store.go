package main

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

const (
	authModeNone  = "none"
	authModeLocal = "local"

	roleAdmin = "admin"
	roleUser  = "user"

	statusActive   = "active"
	statusPending  = "pending"
	statusDisabled = "disabled"

	sessionCookie = "rls_session"
	csrfCookie    = "rls_csrf"
	csrfHeader    = "X-CSRF-Token"

	pbkdf2Iterations = 600_000
	pbkdf2KeyLength  = 32
)

// AuthConfig is the daemon-side auth block. A nil config or mode "none" keeps
// the historical loopback no-auth posture.
type AuthConfig struct {
	Mode               string `json:"mode"`
	DBPath             string `json:"dbPath"`
	UsersRoot          string `json:"usersRoot"`
	TemplateRoot       string `json:"templateRoot"`
	AdminWorkspaceRoot string `json:"adminWorkspaceRoot"`
	CookieSecure       bool   `json:"cookieSecure"`
	TrustedOrigin      string `json:"trustedOrigin"`
	SessionTTLHours    int    `json:"sessionTtlHours"`
	// Hosted provisioning. "local" keeps the historical local-template mode;
	// "vmfarm" creates a real OS account and Home on the user host over SSH.
	Provisioner   string `json:"provisioner"`
	HostAddr      string `json:"hostAddr"`
	HostPort      string `json:"hostPort"`
	HostUser      string `json:"hostUser"`
	HostKey       string `json:"hostKey"`
	NFSClient     string `json:"nfsClient"`
	ProvisionPath string `json:"provisionPath"`
	OverlayRoot   string `json:"overlayRoot"`
	SharedSkills  string `json:"sharedSkills"`
	SkipNFS       bool   `json:"skipNfs"`
	SkipKVM       bool   `json:"skipKvm"`

	// ServiceKeyPath holds the 32-byte key that seals per-service credentials.
	// Empty keeps it next to the auth database.
	ServiceKeyPath string `json:"serviceKeyPath"`
	// Gitea enables the forge adapter for the unified identity fan-out.
	Gitea *GiteaConfig `json:"gitea,omitempty"`

	// Per-user OpenCode runtime, read from the top-level opencode block (not
	// from auth), so the daemon and the cockpit share one config section.
	OpenCodeRuntime string `json:"-"`
	OpenCodePortMin int    `json:"-"`
	OpenCodePortMax int    `json:"-"`
	OpenCodeBin     string `json:"-"`
	OpenCodeImage   string `json:"-"`
}

func loadAuthConfig(path string) (*AuthConfig, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var root struct {
		Auth     AuthConfig `json:"auth"`
		OpenCode struct {
			Runtime string `json:"runtime"`
			PortMin int    `json:"portMin"`
			PortMax int    `json:"portMax"`
			Bin     string `json:"bin"`
			Image   string `json:"image"`
		} `json:"opencode"`
	}
	if err := json.Unmarshal(data, &root); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	cfg := root.Auth
	cfg.OpenCodeRuntime = root.OpenCode.Runtime
	cfg.OpenCodePortMin = root.OpenCode.PortMin
	cfg.OpenCodePortMax = root.OpenCode.PortMax
	cfg.OpenCodeBin = root.OpenCode.Bin
	cfg.OpenCodeImage = root.OpenCode.Image
	if cfg.Mode == "" || cfg.Mode == authModeNone {
		return nil, nil
	}
	if cfg.Mode != authModeLocal {
		return nil, fmt.Errorf("unsupported auth.mode %q", cfg.Mode)
	}
	applyAuthDefaults(&cfg)
	if env := os.Getenv("RLS_AUTH_DB"); env != "" {
		cfg.DBPath = env
	}
	if env := os.Getenv("RLS_USERS_ROOT"); env != "" {
		cfg.UsersRoot = env
	}
	if env := os.Getenv("RLS_TEMPLATE_ROOT"); env != "" {
		cfg.TemplateRoot = env
	}
	if env := os.Getenv("RLS_ADMIN_WORKSPACE"); env != "" {
		cfg.AdminWorkspaceRoot = env
	}
	if env := os.Getenv("RLS_TRUSTED_ORIGIN"); env != "" {
		cfg.TrustedOrigin = env
	}
	if os.Getenv("RLS_COOKIE_SECURE") == "0" {
		cfg.CookieSecure = false
	}
	return &cfg, nil
}

func applyAuthDefaults(cfg *AuthConfig) {
	if cfg.DBPath == "" {
		cfg.DBPath = "/var/lib/rls-ui/rls-ui.db"
	}
	if cfg.UsersRoot == "" {
		cfg.UsersRoot = "/srv/rls-ui/users"
	}
	if cfg.TemplateRoot == "" {
		cfg.TemplateRoot = "/mnt/knowledge/vault_templete"
	}
	if cfg.AdminWorkspaceRoot == "" {
		cfg.AdminWorkspaceRoot = "/mnt/knowledge/home"
	}
	if cfg.SessionTTLHours <= 0 {
		cfg.SessionTTLHours = 168
	}
	if cfg.TrustedOrigin == "" {
		cfg.TrustedOrigin = "https://rls.raxxar.lan"
	}
	if cfg.Provisioner == "" {
		cfg.Provisioner = "local"
	}
	if cfg.HostAddr == "" {
		cfg.HostAddr = "10.66.0.3"
	}
	if cfg.HostPort == "" {
		cfg.HostPort = "22"
	}
	if cfg.HostUser == "" {
		cfg.HostUser = "raxxaramd"
	}
	if cfg.HostKey == "" {
		cfg.HostKey = "/var/lib/rls-ui/ssh/id_ed25519"
	}
	if cfg.NFSClient == "" {
		cfg.NFSClient = "10.66.0.4"
	}
	if cfg.ProvisionPath == "" {
		cfg.ProvisionPath = "/usr/local/bin/rls-provision-user"
	}
}

type authUser struct {
	ID                 string `json:"id"`
	Username           string `json:"username"`
	DisplayName        string `json:"displayName"`
	Email              string `json:"email"`
	Role               string `json:"role"`
	Status             string `json:"status"`
	WorkspaceRoot      string `json:"workspaceRoot"`
	MustChangePassword bool   `json:"mustChangePassword"`
	CreatedAt          string `json:"createdAt"`
	LastLoginAt        string `json:"lastLoginAt"`
}

type authStore struct {
	db *sql.DB
}

func openAuthStore(path string) (*authStore, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create auth state dir: %w", err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("open auth db: %w", err)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`
		PRAGMA journal_mode=WAL;
		PRAGMA foreign_keys=ON;
		PRAGMA busy_timeout=5000;
	`); err != nil {
		db.Close()
		return nil, fmt.Errorf("configure auth db: %w", err)
	}
	if _, err := db.Exec(`
		CREATE TABLE IF NOT EXISTS users (
			id TEXT PRIMARY KEY,
			username TEXT NOT NULL UNIQUE,
			display_name TEXT NOT NULL,
			email TEXT NOT NULL DEFAULT '',
			password_hash TEXT NOT NULL,
			role TEXT NOT NULL,
			status TEXT NOT NULL,
			workspace_root TEXT NOT NULL,
			must_change_password INTEGER NOT NULL DEFAULT 0,
			totp_secret TEXT NOT NULL DEFAULT '',
			totp_enabled INTEGER NOT NULL DEFAULT 0,
			totp_last_step INTEGER NOT NULL DEFAULT 0,
			totp_recovery TEXT NOT NULL DEFAULT '[]',
			emergency_pin_hash TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL,
			last_login_at TEXT NOT NULL DEFAULT ''
		);
		CREATE TABLE IF NOT EXISTS sessions (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			token_hash TEXT NOT NULL UNIQUE,
			csrf_hash TEXT NOT NULL,
			created_at TEXT NOT NULL,
			expires_at TEXT NOT NULL,
			last_seen_at TEXT NOT NULL,
			ip TEXT NOT NULL DEFAULT '',
			user_agent TEXT NOT NULL DEFAULT ''
		);
		CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
		CREATE TABLE IF NOT EXISTS audit_events (
			id TEXT PRIMARY KEY,
			actor_id TEXT NOT NULL,
			action TEXT NOT NULL,
			target TEXT NOT NULL DEFAULT '',
			detail TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS vm_connections (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			label TEXT NOT NULL,
			kind TEXT NOT NULL,
			runtime TEXT NOT NULL DEFAULT '',
			purpose TEXT NOT NULL DEFAULT '',
			workdir TEXT NOT NULL DEFAULT '',
			cpus INTEGER NOT NULL DEFAULT 0,
			memory_mb INTEGER NOT NULL DEFAULT 0,
			image TEXT NOT NULL DEFAULT '',
			ssh_host TEXT NOT NULL DEFAULT '',
			ssh_port INTEGER NOT NULL DEFAULT 0,
			ssh_user TEXT NOT NULL DEFAULT '',
			vnc_host TEXT NOT NULL DEFAULT '',
			vnc_port INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL,
			last_used_at TEXT NOT NULL DEFAULT ''
		);
		CREATE INDEX IF NOT EXISTS vm_connections_user_idx ON vm_connections(user_id);
		CREATE TABLE IF NOT EXISTS user_services (
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			service TEXT NOT NULL,
			external_id TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL,
			permission TEXT NOT NULL DEFAULT '',
			detail TEXT NOT NULL DEFAULT '',
			credential TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL,
			PRIMARY KEY (user_id, service)
		);
		CREATE TABLE IF NOT EXISTS vm_targets (
			user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
			connection_id TEXT NOT NULL,
			runtime TEXT NOT NULL,
			external_name TEXT NOT NULL,
			state TEXT NOT NULL,
			detail TEXT NOT NULL DEFAULT '',
			opencode_port INTEGER NOT NULL DEFAULT 0,
			vnc_host TEXT NOT NULL DEFAULT '',
			vnc_port INTEGER NOT NULL DEFAULT 0,
			ssh_host TEXT NOT NULL DEFAULT '',
			ssh_user TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL
		);
	`); err != nil {
		db.Close()
		return nil, fmt.Errorf("create auth schema: %w", err)
	}
	// Additive migration for databases created before two-factor authentication.
	_, _ = db.Exec(`ALTER TABLE users ADD COLUMN totp_secret TEXT NOT NULL DEFAULT ''`)
	_, _ = db.Exec(`ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0`)
	_, _ = db.Exec(`ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0`)
	_, _ = db.Exec(`ALTER TABLE users ADD COLUMN totp_recovery TEXT NOT NULL DEFAULT '[]'`)
	// Additive migration for the operator emergency PIN (login-only fallback).
	_, _ = db.Exec(`ALTER TABLE users ADD COLUMN emergency_pin_hash TEXT NOT NULL DEFAULT ''`)
	// Additive migration for databases created before the OpenCode port column.
	_, _ = db.Exec(`ALTER TABLE vm_targets ADD COLUMN opencode_port INTEGER NOT NULL DEFAULT 0`)
	_, _ = db.Exec(`ALTER TABLE vm_targets ADD COLUMN vnc_host TEXT NOT NULL DEFAULT ''`)
	_, _ = db.Exec(`ALTER TABLE vm_targets ADD COLUMN vnc_port INTEGER NOT NULL DEFAULT 0`)
	_, _ = db.Exec(`ALTER TABLE vm_targets ADD COLUMN ssh_host TEXT NOT NULL DEFAULT ''`)
	_, _ = db.Exec(`ALTER TABLE vm_targets ADD COLUMN ssh_user TEXT NOT NULL DEFAULT ''`)
	_ = os.Chmod(path, 0o600)
	return &authStore{db: db}, nil
}

func (s *authStore) close() error { return s.db.Close() }

func randomToken(bytes int) (string, error) {
	buf := make([]byte, bytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func randomID(prefix string) (string, error) {
	token, err := randomToken(12)
	if err != nil {
		return "", err
	}
	return prefix + token, nil
}

func tokenHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func hashPassword(password string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key, err := pbkdf2.Key(sha256.New, password, salt, pbkdf2Iterations, pbkdf2KeyLength)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf(
		"pbkdf2-sha256$%d$%s$%s",
		pbkdf2Iterations,
		base64.RawURLEncoding.EncodeToString(salt),
		base64.RawURLEncoding.EncodeToString(key),
	), nil
}

func verifyPassword(encoded, password string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2-sha256" {
		return false
	}
	var iterations int
	if _, err := fmt.Sscanf(parts[1], "%d", &iterations); err != nil || iterations <= 0 {
		return false
	}
	salt, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return false
	}
	want, err := base64.RawURLEncoding.DecodeString(parts[3])
	if err != nil {
		return false
	}
	got, err := pbkdf2.Key(sha256.New, password, salt, iterations, len(want))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(got, want) == 1
}

func (s *authStore) createUser(ctx context.Context, user authUser, password string) error {
	hash, err := hashPassword(password)
	if err != nil {
		return err
	}
	if user.ID == "" {
		user.ID, err = randomID("usr_")
		if err != nil {
			return err
		}
	}
	if user.CreatedAt == "" {
		user.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	mustChange := 0
	if user.MustChangePassword {
		mustChange = 1
	}
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO users (id, username, display_name, email, password_hash, role, status, workspace_root, must_change_password, created_at, last_login_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		user.ID, user.Username, user.DisplayName, user.Email, hash, user.Role, user.Status, user.WorkspaceRoot, mustChange, user.CreatedAt, user.LastLoginAt,
	)
	return err
}

func (s *authStore) findUserByUsername(ctx context.Context, username string) (authUser, string, error) {
	var user authUser
	var hash string
	var mustChange int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, username, display_name, email, password_hash, role, status, workspace_root, must_change_password, created_at, last_login_at
		FROM users WHERE username = ?`, username).Scan(
		&user.ID, &user.Username, &user.DisplayName, &user.Email, &hash, &user.Role, &user.Status,
		&user.WorkspaceRoot, &mustChange, &user.CreatedAt, &user.LastLoginAt,
	)
	if err != nil {
		return authUser{}, "", err
	}
	user.MustChangePassword = mustChange == 1
	return user, hash, nil
}

func (s *authStore) getUserByUsername(ctx context.Context, username string) (authUser, error) {
	user, _, err := s.findUserByUsername(ctx, username)
	return user, err
}

func (s *authStore) getUser(ctx context.Context, id string) (authUser, error) {
	var user authUser
	var mustChange int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, username, display_name, email, role, status, workspace_root, must_change_password, created_at, last_login_at
		FROM users WHERE id = ?`, id).Scan(
		&user.ID, &user.Username, &user.DisplayName, &user.Email, &user.Role, &user.Status,
		&user.WorkspaceRoot, &mustChange, &user.CreatedAt, &user.LastLoginAt,
	)
	user.MustChangePassword = mustChange == 1
	return user, err
}

func (s *authStore) listUsers(ctx context.Context) ([]authUser, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, username, display_name, email, role, status, workspace_root, must_change_password, created_at, last_login_at
		FROM users ORDER BY created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var users []authUser
	for rows.Next() {
		var user authUser
		var mustChange int
		if err := rows.Scan(&user.ID, &user.Username, &user.DisplayName, &user.Email, &user.Role, &user.Status, &user.WorkspaceRoot, &mustChange, &user.CreatedAt, &user.LastLoginAt); err != nil {
			return nil, err
		}
		user.MustChangePassword = mustChange == 1
		users = append(users, user)
	}
	return users, rows.Err()
}

func (s *authStore) setUserStatus(ctx context.Context, id, status string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE users SET status = ? WHERE id = ?`, status, id)
	return err
}

func (s *authStore) setUserPassword(ctx context.Context, id, password string, mustChange bool) error {
	hash, err := hashPassword(password)
	if err != nil {
		return err
	}
	must := 0
	if mustChange {
		must = 1
	}
	_, err = s.db.ExecContext(ctx, `UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?`, hash, must, id)
	return err
}

func (s *authStore) markLogin(ctx context.Context, id string) {
	_, _ = s.db.ExecContext(ctx, `UPDATE users SET last_login_at = ? WHERE id = ?`, time.Now().UTC().Format(time.RFC3339), id)
}

func (s *authStore) createSession(ctx context.Context, userID string, ttl time.Duration, ip, agent string) (string, string, error) {
	token, err := randomToken(32)
	if err != nil {
		return "", "", err
	}
	csrf, err := randomToken(32)
	if err != nil {
		return "", "", err
	}
	id, err := randomID("ses_")
	if err != nil {
		return "", "", err
	}
	now := time.Now().UTC()
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO sessions (id, user_id, token_hash, csrf_hash, created_at, expires_at, last_seen_at, ip, user_agent)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, userID, tokenHash(token), tokenHash(csrf), now.Format(time.RFC3339), now.Add(ttl).Format(time.RFC3339), now.Format(time.RFC3339), ip, agent,
	)
	return token, csrf, err
}

func (s *authStore) sessionUser(ctx context.Context, token string) (authUser, error) {
	var user authUser
	var mustChange int
	var expires string
	err := s.db.QueryRowContext(ctx, `
		SELECT u.id, u.username, u.display_name, u.email, u.role, u.status, u.workspace_root,
		       u.must_change_password, u.created_at, u.last_login_at, s.expires_at
		FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ?`, tokenHash(token)).Scan(
		&user.ID, &user.Username, &user.DisplayName, &user.Email, &user.Role, &user.Status,
		&user.WorkspaceRoot, &mustChange, &user.CreatedAt, &user.LastLoginAt, &expires,
	)
	if err != nil {
		return authUser{}, err
	}
	user.MustChangePassword = mustChange == 1
	expiry, err := time.Parse(time.RFC3339, expires)
	if err != nil || time.Now().UTC().After(expiry) {
		return authUser{}, sql.ErrNoRows
	}
	return user, nil
}

// touchSession records activity and slides the expiry forward once less than
// half the TTL remains. Without the slide, a session used every day still dies
// at the wall — the app then reads the 401 as "credentials rejected" instead of
// "sign in again". Reports whether the expiry moved so the caller can re-issue
// the cookie with the same horizon.
func (s *authStore) touchSession(ctx context.Context, token string, ttl time.Duration) bool {
	now := time.Now().UTC()
	hash := tokenHash(token)
	// Activity is recorded on every authenticated request; the expiry only
	// moves inside the renewal window. Both in one UPDATE meant last_seen_at
	// froze for the first half of the TTL, so it stopped being a usable sign
	// of a session that is actually in use.
	live, err := s.db.ExecContext(ctx, `
		UPDATE sessions SET last_seen_at = ?
		WHERE token_hash = ? AND expires_at > ?`,
		now.Format(time.RFC3339), hash, now.Format(time.RFC3339),
	)
	if err != nil {
		return false
	}
	if rows, rowsErr := live.RowsAffected(); rowsErr != nil || rows == 0 {
		return false
	}
	slid, err := s.db.ExecContext(ctx, `
		UPDATE sessions SET expires_at = ?
		WHERE token_hash = ? AND expires_at > ? AND expires_at < ?`,
		now.Add(ttl).Format(time.RFC3339), hash,
		now.Format(time.RFC3339), now.Add(ttl/2).Format(time.RFC3339),
	)
	if err != nil {
		return false
	}
	moved, err := slid.RowsAffected()
	return err == nil && moved > 0
}

func (s *authStore) deleteSession(ctx context.Context, token string) {
	_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, tokenHash(token))
}

func (s *authStore) deleteUserSessions(ctx context.Context, userID string) {
	_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
}

func (s *authStore) audit(ctx context.Context, actorID, action, target, detail string) {
	id, err := randomID("aud_")
	if err != nil {
		return
	}
	_, _ = s.db.ExecContext(ctx, `
		INSERT INTO audit_events (id, actor_id, action, target, detail, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`,
		id, actorID, action, target, detail, time.Now().UTC().Format(time.RFC3339),
	)
}

type loginLimiter struct {
	mu       sync.Mutex
	attempts map[string][]time.Time
}

func newLoginLimiter() *loginLimiter {
	return &loginLimiter{attempts: make(map[string][]time.Time)}
}

func (l *loginLimiter) allow(key string, now time.Time) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	const window = 5 * time.Minute
	cutoff := now.Add(-window)
	kept := l.attempts[key][:0]
	for _, at := range l.attempts[key] {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= 5 {
		l.attempts[key] = kept
		retry := window - now.Sub(kept[0])
		if retry < time.Second {
			retry = time.Second
		}
		return false, retry
	}
	l.attempts[key] = append(kept, now)
	return true, 0
}

func (l *loginLimiter) reset(key string) {
	l.mu.Lock()
	delete(l.attempts, key)
	l.mu.Unlock()
}

func (s *authStore) deleteUser(ctx context.Context, id string) {
	_, _ = s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id)
}

// Per-service provisioning state. A user is one account in the cockpit and a
// provisoned identity in every service the cockpit talks to; each row records
// whether that service is ready, still pending, degraded (a create step failed
// and can be retried) or disabled with the account.
const (
	serviceStatusReady    = "ready"
	serviceStatusPending  = "pending"
	serviceStatusDegraded = "degraded"
	serviceStatusDisabled = "disabled"
)

type userService struct {
	Service    string `json:"service"`
	ExternalID string `json:"externalId,omitempty"`
	Status     string `json:"status"`
	Permission string `json:"permission,omitempty"`
	Detail     string `json:"detail,omitempty"`
	// Credential is the service-side secret, sealed by the vault. It is never
	// serialized to a client.
	Credential string `json:"-"`
	UpdatedAt  string `json:"updatedAt"`
}

func (s *authStore) setUserService(ctx context.Context, userID string, svc userService) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO user_services (user_id, service, external_id, status, permission, detail, credential, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, service) DO UPDATE SET
			external_id = excluded.external_id,
			status = excluded.status,
			permission = excluded.permission,
			detail = excluded.detail,
			credential = excluded.credential,
			updated_at = excluded.updated_at`,
		userID, svc.Service, svc.ExternalID, svc.Status, svc.Permission, svc.Detail, svc.Credential, svc.UpdatedAt)
	return err
}

func (s *authStore) userServices(ctx context.Context, userID string) ([]userService, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT service, external_id, status, permission, detail, credential, updated_at
		FROM user_services WHERE user_id = ? ORDER BY service`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	services := []userService{}
	for rows.Next() {
		var svc userService
		if err := rows.Scan(&svc.Service, &svc.ExternalID, &svc.Status, &svc.Permission, &svc.Detail, &svc.Credential, &svc.UpdatedAt); err != nil {
			return nil, err
		}
		services = append(services, svc)
	}
	return services, rows.Err()
}

func (s *authStore) userService(ctx context.Context, userID, service string) (userService, error) {
	var svc userService
	err := s.db.QueryRowContext(ctx, `
		SELECT service, external_id, status, permission, detail, credential, updated_at
		FROM user_services WHERE user_id = ? AND service = ?`, userID, service).Scan(
		&svc.Service, &svc.ExternalID, &svc.Status, &svc.Permission, &svc.Detail, &svc.Credential, &svc.UpdatedAt,
	)
	return svc, err
}

func (s *authStore) allUserServices(ctx context.Context) (map[string][]userService, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT user_id, service, external_id, status, permission, detail, credential, updated_at
		FROM user_services ORDER BY user_id, service`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byUser := map[string][]userService{}
	for rows.Next() {
		var userID string
		var svc userService
		if err := rows.Scan(&userID, &svc.Service, &svc.ExternalID, &svc.Status, &svc.Permission, &svc.Detail, &svc.Credential, &svc.UpdatedAt); err != nil {
			return nil, err
		}
		byUser[userID] = append(byUser[userID], svc)
	}
	return byUser, rows.Err()
}

// totpState is a user's second-factor state. Secret and recovery are sealed /
// hashed by the caller; the store only moves strings.
type totpState struct {
	Secret   string
	Enabled  bool
	LastStep uint64
	Recovery string
}

func (s *authStore) getTOTP(ctx context.Context, userID string) (totpState, error) {
	var state totpState
	var enabled int
	var lastStep int64
	err := s.db.QueryRowContext(ctx, `
		SELECT totp_secret, totp_enabled, totp_last_step, totp_recovery FROM users WHERE id = ?`, userID).Scan(
		&state.Secret, &enabled, &lastStep, &state.Recovery,
	)
	state.Enabled = enabled == 1
	if lastStep > 0 {
		state.LastStep = uint64(lastStep)
	}
	return state, err
}

func (s *authStore) getEmergencyPin(ctx context.Context, userID string) (string, error) {
	var hash string
	err := s.db.QueryRowContext(ctx, `SELECT emergency_pin_hash FROM users WHERE id = ?`, userID).Scan(&hash)
	return hash, err
}

func (s *authStore) setEmergencyPin(ctx context.Context, userID, hash string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE users SET emergency_pin_hash = ? WHERE id = ?`, hash, userID)
	return err
}

func (s *authStore) setTOTP(ctx context.Context, userID, secret string, enabled bool, lastStep uint64, recovery string) error {
	flag := 0
	if enabled {
		flag = 1
	}
	_, err := s.db.ExecContext(ctx, `
		UPDATE users SET totp_secret = ?, totp_enabled = ?, totp_last_step = ?, totp_recovery = ? WHERE id = ?`,
		secret, flag, int64(lastStep), recovery, userID)
	return err
}
