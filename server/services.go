package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// A user is one cockpit account and one provisioned identity in every service
// the cockpit talks to. This file owns the fan-out: what each service is, how
// to create it, and how to disable or repair it.

const (
	serviceUI       = "ui"
	serviceHost     = "host"
	serviceGitea    = "gitea"
	serviceOpenCode = "opencode"
	serviceOffice   = "office"
	serviceVM       = "vm"
	serviceFiles    = "files"
	serviceTerminal = "terminal"
)

// serviceStatusOnDemand marks a service that needs no account at creation but
// is created the first time the user reaches it (sandbox, VM clone, WOPI token).
const serviceStatusOnDemand = "on-demand"

const (
	permissionNone  = "none"
	permissionRead  = "read"
	permissionWrite = "write"
	permissionOwn   = "own"
	permissionHost  = "host"
	permissionAdmin = "admin"
	permissionOn    = "on"
	permissionOff   = "off"
)

// provisionedServices is the order the admin API reports and the UI renders.
var provisionedServices = []string{
	serviceUI, serviceHost, serviceGitea, serviceOpenCode, serviceOffice, serviceVM, serviceFiles, serviceTerminal,
}

func validServicePermission(service, permission string) bool {
	switch service {
	case serviceGitea:
		return permission == permissionNone || permission == permissionRead || permission == permissionWrite || permission == permissionAdmin
	case serviceOpenCode, serviceOffice, serviceFiles:
		return permission == permissionNone || permission == permissionOwn
	case serviceTerminal:
		return permission == permissionNone || permission == permissionOwn || permission == permissionHost
	case serviceVM:
		return permission == permissionOff || permission == permissionOn
	case serviceUI:
		return permission == permissionNone || permission == permissionWrite || permission == permissionAdmin
	case serviceHost:
		return permission == permissionNone || permission == permissionOwn || permission == permissionHost
	}
	return false
}

func defaultServicePermission(service, role string) string {
	admin := role == roleAdmin
	switch service {
	case serviceUI:
		if admin {
			return permissionAdmin
		}
		return permissionWrite
	case serviceGitea:
		if admin {
			return permissionAdmin
		}
		return permissionWrite
	case serviceOpenCode, serviceOffice, serviceFiles:
		return permissionOwn
	case serviceTerminal:
		if admin {
			return permissionHost
		}
		return permissionOwn
	case serviceVM:
		return permissionOn
	case serviceHost:
		if admin {
			return permissionHost
		}
		return permissionOwn
	}
	return permissionNone
}

// serviceVault seals per-service credentials at rest. The key is a local file
// next to the auth database, mode 0600, generated on first use.
type serviceVault struct{ aead cipher.AEAD }

func newServiceVault(path string) (*serviceVault, error) {
	key, err := loadOrCreateVaultKey(path)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &serviceVault{aead: aead}, nil
}

func loadOrCreateVaultKey(path string) ([]byte, error) {
	if strings.TrimSpace(path) == "" {
		return nil, fmt.Errorf("service key path is empty")
	}
	data, err := os.ReadFile(path)
	if err == nil {
		if len(data) != 32 {
			return nil, fmt.Errorf("service key %s has %d bytes, want 32", path, len(data))
		}
		return data, nil
	}
	if !os.IsNotExist(err) {
		return nil, err
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	// O_EXCL so two processes cannot race to different keys.
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if os.IsExist(err) {
			return loadOrCreateVaultKey(path)
		}
		return nil, err
	}
	defer file.Close()
	if _, err := file.Write(key); err != nil {
		return nil, err
	}
	log.Printf("service vault: generated %s", path)
	return key, nil
}

func (v *serviceVault) seal(value string) (string, error) {
	if value == "" {
		return "", nil
	}
	nonce := make([]byte, v.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := v.aead.Seal(nonce, nonce, []byte(value), nil)
	return base64.RawStdEncoding.EncodeToString(sealed), nil
}

func (v *serviceVault) open(encoded string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	raw, err := base64.RawStdEncoding.DecodeString(encoded)
	if err != nil {
		return "", err
	}
	size := v.aead.NonceSize()
	if len(raw) < size {
		return "", fmt.Errorf("sealed value is truncated")
	}
	plain, err := v.aead.Open(nil, raw[:size], raw[size:], nil)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

func nowUTC() string { return time.Now().UTC().Format(time.RFC3339) }

// ensureUserServices provisions every service, or the single one named in only,
// and records the outcome per service. It never aborts the whole user on one
// failing service: that service is marked degraded and can be retried.
func (a *authService) ensureUserServices(ctx context.Context, user authUser, secret, only string) []userService {
	services := provisionedServices
	if only != "" {
		services = []string{only}
	}
	results := make([]userService, 0, len(services))
	for _, service := range services {
		results = append(results, a.ensureUserService(ctx, user, secret, service))
	}
	return results
}

func (a *authService) ensureUserService(ctx context.Context, user authUser, secret, service string) userService {
	existing, err := a.store.userService(ctx, user.ID, service)
	if err != nil {
		existing = userService{Service: service}
	}
	permission := existing.Permission
	if permission == "" {
		permission = defaultServicePermission(service, user.Role)
	}
	row := userService{
		Service:    service,
		ExternalID: existing.ExternalID,
		Status:     existing.Status,
		Permission: permission,
		Detail:     existing.Detail,
		Credential: existing.Credential,
		UpdatedAt:  nowUTC(),
	}

	// A ready row is left alone; "retry" clears the status first.
	if existing.Status == serviceStatusReady || existing.Status == serviceStatusOnDemand {
		if existing.Permission == "" {
			a.persistService(ctx, user.ID, row)
		}
		return row
	}

	settle := func(status, detail string) userService {
		row.Status = status
		row.Detail = detail
		row.UpdatedAt = nowUTC()
		a.persistService(ctx, user.ID, row)
		return row
	}

	switch service {
	case serviceUI:
		return settle(serviceStatusReady, "cockpit account and workspace")
	case serviceFiles, serviceTerminal:
		return settle(serviceStatusReady, "surface flag, no account")
	case serviceOpenCode:
		return settle(serviceStatusOnDemand, "per-user agent starts on first use")
	case serviceOffice:
		return settle(serviceStatusOnDemand, "scoped document token on demand")
	case serviceVM:
		return settle(serviceStatusOnDemand, "clone on first connect")
	case serviceHost:
		privateKey, _, err := a.provisionHostHomeWithFallback(ctx, user)
		if err != nil {
			return settle(serviceStatusDegraded, "host workspace: "+err.Error())
		}
		if privateKey != "" {
			if sealed, sealErr := a.vault.seal(privateKey); sealErr == nil {
				row.Credential = sealed
			}
		}
		return settle(serviceStatusReady, fmt.Sprintf("ssh %s@%s", user.Username, a.cfg.HostAddr))
	case serviceGitea:
		if a.gitea == nil {
			return settle(serviceStatusDegraded, "gitea is not configured")
		}
		externalID, err := a.gitea.ensureUser(ctx, user, secret)
		if err != nil {
			return settle(serviceStatusDegraded, "gitea: "+err.Error())
		}
		row.ExternalID = externalID
		if sealed, sealErr := a.vault.seal(secret); sealErr == nil {
			row.Credential = sealed
		}
		return settle(serviceStatusReady, "forge account "+externalID)
	}
	return settle(serviceStatusDegraded, "unknown service")
}

func (a *authService) persistService(ctx context.Context, userID string, row userService) {
	if err := a.store.setUserService(ctx, userID, row); err != nil {
		log.Printf("service state %s/%s: %v", userID, row.Service, err)
	}
}

// provisionHostHomeWithFallback keeps the local-template mode for loopback dev
// and uses the real host account when the vmfarm provisioner is configured.
func (a *authService) provisionHostHomeWithFallback(ctx context.Context, user authUser) (string, string, error) {
	if a.cfg.Provisioner == "vmfarm" {
		return a.provisionHostHome(user.Username, user.DisplayName)
	}
	if err := provisionUserHome(a.cfg, user.Username, user.DisplayName); err != nil {
		return "", "", err
	}
	return "", "", nil
}

// setServicePermission stores one flag after validating it for that service.
func (a *authService) setServicePermission(ctx context.Context, user authUser, service, permission string) error {
	if !validServicePermission(service, permission) {
		return fmt.Errorf("invalid permission %q for %s", permission, service)
	}
	row, err := a.store.userService(ctx, user.ID, service)
	if err != nil {
		// No row yet: start from the same defaults the console shows, so a
		// permission change does not invent a misleading "surface flag" row.
		row = userService{Service: service, Status: serviceStatusOnDemand, Detail: "created on first use"}
		switch service {
		case serviceUI, serviceFiles, serviceTerminal:
			row.Status = serviceStatusReady
			row.Detail = "surface flag, no account"
		case serviceHost:
			row.Status = serviceStatusReady
			row.Detail = "OS account"
		case serviceGitea:
			row.Status = serviceStatusReady
			row.Detail = "forge account"
		}
	}
	row.Permission = permission
	row.UpdatedAt = nowUTC()
	return a.store.setUserService(ctx, user.ID, row)
}

// disableUserServices reverses the fan-out. It reports per-service results so a
// partially disabled user is visible instead of silently half-open.
func (a *authService) disableUserServices(ctx context.Context, user authUser) []userService {
	rows, _ := a.store.userServices(ctx, user.ID)
	results := make([]userService, 0, len(rows))
	for _, row := range rows {
		detail := "disabled"
		status := serviceStatusDisabled
		switch row.Service {
		case serviceHost:
			if a.cfg.Provisioner == "vmfarm" {
				if err := a.setHostAccountEnabled(user.Username, false); err != nil {
					status, detail = serviceStatusDegraded, "host lock: "+err.Error()
				} else {
					detail = "OS shell locked"
				}
			} else {
				detail = "local workspace kept"
			}
		case serviceGitea:
			if a.gitea != nil {
				if err := a.gitea.setLoginAllowed(ctx, user.Username, false); err != nil {
					status, detail = serviceStatusDegraded, "gitea: "+err.Error()
				} else {
					detail = "forge login prohibited"
				}
			} else {
				detail = "gitea is not configured"
			}
		case serviceFiles, serviceTerminal, serviceOpenCode, serviceOffice, serviceVM:
			detail = "no remote account"
		}
		row.Status = status
		row.Detail = detail
		row.UpdatedAt = nowUTC()
		a.persistService(ctx, user.ID, row)
		results = append(results, row)
	}
	return results
}

func (a *authService) enableUserServices(ctx context.Context, user authUser) []userService {
	rows, _ := a.store.userServices(ctx, user.ID)
	results := make([]userService, 0, len(rows))
	for _, row := range rows {
		detail := "enabled"
		status := serviceStatusReady
		switch row.Service {
		case serviceOpenCode:
			status = serviceStatusOnDemand
		case serviceOffice, serviceVM:
			status = serviceStatusOnDemand
		case serviceHost:
			if a.cfg.Provisioner == "vmfarm" {
				if err := a.setHostAccountEnabled(user.Username, true); err != nil {
					status, detail = serviceStatusDegraded, "host unlock: "+err.Error()
				} else {
					detail = "OS shell unlocked"
				}
			}
		case serviceGitea:
			if a.gitea != nil {
				if err := a.gitea.setLoginAllowed(ctx, user.Username, true); err != nil {
					status, detail = serviceStatusDegraded, "gitea: "+err.Error()
				} else {
					detail = "forge login allowed"
				}
			}
		}
		row.Status = status
		row.Detail = detail
		row.UpdatedAt = nowUTC()
		a.persistService(ctx, user.ID, row)
		results = append(results, row)
	}
	return results
}

// rotateUserServiceSecret pushes a new password to every service that holds one.
func (a *authService) rotateUserServiceSecret(ctx context.Context, user authUser, secret string) []userService {
	rows, _ := a.store.userServices(ctx, user.ID)
	results := make([]userService, 0, len(rows))
	for _, row := range rows {
		switch row.Service {
		case serviceGitea:
			if a.gitea == nil {
				row.Status = serviceStatusDegraded
				row.Detail = "gitea is not configured"
				break
			}
			if err := a.gitea.setPassword(ctx, user.Username, secret); err != nil {
				row.Status = serviceStatusDegraded
				row.Detail = "gitea: " + err.Error()
				break
			}
			if sealed, err := a.vault.seal(secret); err == nil {
				row.Credential = sealed
			}
			row.Status = serviceStatusReady
			row.Detail = "forge password rotated"
		}
		row.UpdatedAt = nowUTC()
		a.persistService(ctx, user.ID, row)
		results = append(results, row)
	}
	return results
}

// setHostAccountEnabled locks or unlocks the OS account without deleting it.
// Key-only SSH ignores a locked password hash, so the shell is changed too.
func (a *authService) setHostAccountEnabled(username string, enabled bool) error {
	action := "sudo -n usermod -L -s /usr/sbin/nologin " + shellQuote(username) + " && sudo -n pkill -u " + shellQuote(username) + " || true"
	if enabled {
		action = "sudo -n usermod -U -s /bin/bash " + shellQuote(username)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, err := runHostSSH(ctx, a.cfg, "", action)
	return err
}

// servicePermissionFor resolves the effective flag for a user and service.
func (a *authService) servicePermissionFor(ctx context.Context, user authUser, service string) string {
	if row, err := a.store.userService(ctx, user.ID, service); err == nil && row.Permission != "" {
		return row.Permission
	}
	return defaultServicePermission(service, user.Role)
}

// serviceForPath maps a request path to the surface flag that gates it. An
// empty service means the path is not gated by a per-service flag.
func serviceForPath(path string) string {
	switch {
	case strings.HasPrefix(path, "/opencode"):
		return serviceOpenCode
	case strings.HasPrefix(path, "/api/office"), strings.HasPrefix(path, "/ui/wopi"):
		return serviceOffice
	case strings.HasPrefix(path, "/api/vm"), strings.HasPrefix(path, "/ws/vm"):
		return serviceVM
	case path == "/ws/pty":
		return serviceTerminal
	case strings.HasPrefix(path, "/api/files"), strings.HasPrefix(path, "/api/repos"):
		return serviceFiles
	}
	return ""
}

// allowServiceRequest is the enforcement point for the per-service flags. An
// admin always passes: the owner must never be able to lock themselves out of a
// surface, and admin is the trusted role. A regular user is denied by a missing,
// "none" or "off" flag.
func (a *authService) allowServiceRequest(ctx context.Context, user authUser, service string) bool {
	if user.Role == roleAdmin {
		return true
	}
	permission := a.servicePermissionFor(ctx, user, service)
	return permission != "" && permission != permissionNone && permission != permissionOff
}

// maxServicePermission is the highest level a service understands, used when an
// admin asks for every privilege at once.
func maxServicePermission(service string) string {
	switch service {
	case serviceGitea, serviceUI:
		return permissionAdmin
	case serviceHost, serviceTerminal:
		return permissionHost
	case serviceVM:
		return permissionOn
	}
	return permissionOwn
}
