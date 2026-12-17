package main

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type authContextKey struct{}

type authService struct {
	cfg            *AuthConfig
	store          *authStore
	limiter        *loginLimiter
	dummyHash      string
	adminRepo      []RepoConfig
	officeUpstream *url.URL
	vault          *serviceVault
	gitea          *giteaClient
	tickets        *wsTickets
	openCodeMu     sync.Mutex
}

func newAuthService(cfg *AuthConfig, adminRepos []RepoConfig) (*authService, error) {
	store, err := openAuthStore(cfg.DBPath)
	if err != nil {
		return nil, err
	}
	dummy, err := hashPassword("not-a-real-password")
	if err != nil {
		store.close()
		return nil, err
	}
	keyPath := strings.TrimSpace(cfg.ServiceKeyPath)
	if keyPath == "" {
		keyPath = filepath.Join(filepath.Dir(cfg.DBPath), "service.key")
	}
	vault, err := newServiceVault(keyPath)
	if err != nil {
		store.close()
		return nil, fmt.Errorf("service vault: %w", err)
	}
	return &authService{
		cfg:       cfg,
		store:     store,
		limiter:   newLoginLimiter(),
		dummyHash: dummy,
		adminRepo: adminRepos,
		vault:     vault,
		gitea:     newGiteaClient(cfg.Gitea),
		tickets:   newWSTickets(),
	}, nil
}

func (a *authService) close() error { return a.store.close() }

func (a *authService) setOfficeUpstream(upstream *url.URL) { a.officeUpstream = upstream }

func userFrom(ctx context.Context) (authUser, bool) {
	user, ok := ctx.Value(authContextKey{}).(authUser)
	return user, ok
}

func userFromRequest(r *http.Request) (authUser, bool) {
	return userFrom(r.Context())
}

func requestIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	// The daemon only listens on loopback; the phone/VPS nginx proxies are the
	// trusted hop there. Trust a forwarded address only from that loopback hop
	// so a direct remote client cannot choose its own rate-limit bucket.
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		if candidate := strings.TrimSpace(r.Header.Get("X-Real-IP")); net.ParseIP(candidate) != nil {
			return candidate
		}
		if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
			first := strings.TrimSpace(strings.Split(forwarded, ",")[0])
			if net.ParseIP(first) != nil {
				return first
			}
		}
	}
	return host
}

func (a *authService) originAllowed(origin string) bool {
	if origin == "" {
		return true
	}
	if isLoopbackOrigin(origin) {
		return true
	}
	return a.cfg.TrustedOrigin != "" && origin == a.cfg.TrustedOrigin
}

func (a *authService) validCSRF(r *http.Request) bool {
	cookie, err := r.Cookie(csrfCookie)
	if err != nil {
		return false
	}
	header := r.Header.Get(csrfHeader)
	if header == "" || subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(header)) != 1 {
		return false
	}
	return a.originAllowed(r.Header.Get("Origin"))
}

func isUnsafeMethod(method string) bool {
	return method == http.MethodPost || method == http.MethodPatch || method == http.MethodPut || method == http.MethodDelete
}

func publicAuthPath(path string) bool {
	return path == "/health" || path == "/api/auth/login" || path == "/api/auth/logout" || path == ssoTicketPath
}

// nativeClientHeader marks a login from an app that has no cookie jar. Such a
// client asks for the session token in the response body instead of a cookie;
// a browser never sends this header, so the HttpOnly cookie stays the browser's
// only proof.
const nativeClientHeader = "X-RLS-Client"

// sessionTokenHeader carries the session for native clients. A phone has no
// cookie jar and no CSRF double-submit, so it presents the same session token
// as a header instead of the rls_session cookie.
const sessionTokenHeader = "X-RLS-Token"

// sessionCredential is the session proof on a request and where it came from.
// The distinction matters for CSRF: a cookie is ambient and needs the
// double-submit check, a header is not and cannot be attached cross-site.
type sessionCredential struct {
	token      string
	fromCookie bool
}

func sessionCredentialFrom(r *http.Request) sessionCredential {
	if cookie, err := r.Cookie(sessionCookie); err == nil {
		if value := strings.TrimSpace(cookie.Value); value != "" {
			return sessionCredential{token: value, fromCookie: true}
		}
	}
	if value := strings.TrimSpace(r.Header.Get(sessionTokenHeader)); value != "" {
		return sessionCredential{token: value}
	}
	if authorization := r.Header.Get("Authorization"); authorization != "" {
		// nginx injects Basic auth for the admin OpenCode upstream on the
		// /ui/daemon/ seam; only a Bearer value is a session.
		if value, ok := strings.CutPrefix(authorization, "Bearer "); ok {
			if value = strings.TrimSpace(value); value != "" {
				return sessionCredential{token: value}
			}
		}
	}
	return sessionCredential{}
}

func sessionToken(r *http.Request) string {
	return sessionCredentialFrom(r).token
}

func (a *authService) unauthorized(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
}

// openCodeAuthMessage is posted by the gate's sign-in page to the cockpit, so
// the Desktop pane can explain a rejected frame instead of showing a dead body.
const openCodeAuthMessage = "rls-auth-required"

// wantsHTMLPage reports whether the request is a browser navigation (a frame
// document or a top-level page) rather than an asset or API call. Only
// navigations answer with a human-readable page; everything else keeps JSON.
func wantsHTMLPage(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Dest") {
	case "document", "iframe", "frame", "embed", "object":
		return true
	}
	return r.Method == http.MethodGet && strings.Contains(r.Header.Get("Accept"), "text/html")
}

// authRequiredPage renders a small page for a framed navigation that arrived
// without a cockpit session. It never prompts for credentials: the cockpit
// login at /ui is the only login, so the page reports back and points there.
func (a *authService) authRequiredPage(w http.ResponseWriter) {
	target := a.cfg.TrustedOrigin
	if target == "" {
		target = "*"
	}
	link := "/ui/"
	if a.cfg.TrustedOrigin != "" {
		link = strings.TrimRight(a.cfg.TrustedOrigin, "/") + "/ui/"
	}
	// The parent origin is injected as a JS string literal, so escape the few
	// characters that could end the literal.
	jsTarget := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`, "<", `\u003c`).Replace(target)
	body := strings.NewReplacer(
		"{{TARGET}}", jsTarget,
		"{{MESSAGE}}", openCodeAuthMessage,
		"{{LINK}}", html.EscapeString(link),
	).Replace(authRequiredPageTemplate)

	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusUnauthorized)
	_, _ = io.WriteString(w, body)
}

const authRequiredPageTemplate = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenCode sign-in required</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 1.25rem; font: 13px/1.5 ui-sans-serif, system-ui, sans-serif;
         background: #fafafa; color: #1f2328; }
  @media (prefers-color-scheme: dark) { body { background: #0d1117; color: #e6edf3; } }
  h1 { margin: 0 0 .4rem; font-size: 14px; }
  p { margin: 0 0 .6rem; }
  a { color: #0969da; }
  @media (prefers-color-scheme: dark) { a { color: #4493f8; } }
</style>
<h1>OpenCode needs a cockpit sign-in</h1>
<p>This view runs on its own origin and rides the cockpit session. Open
<a href="{{LINK}}" target="_top">the cockpit</a>, sign in, then reopen the
Desktop tab.</p>
<script>
(function () {
  try {
    window.parent.postMessage({ type: "{{MESSAGE}}" }, "{{TARGET}}");
  } catch (error) {
    /* A parent that refuses the message still sees this page. */
  }
})();
</script>
`

func (a *authService) protect(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions || publicAuthPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		credential := sessionCredentialFrom(r)
		if credential.token == "" {
			if user, ok := a.wsTicketUser(r); ok {
				next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), authContextKey{}, user)))
				return
			}
			a.unauthorized(w)
			return
		}
		user, err := a.store.sessionUser(r.Context(), credential.token)
		if err != nil || user.Status != statusActive {
			a.unauthorized(w)
			return
		}
		// Only the ambient cookie needs the double-submit check: a header
		// credential cannot be attached to a cross-site request by a browser.
		if credential.fromCookie && isUnsafeMethod(r.Method) && !a.validCSRF(r) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid CSRF token"})
			return
		}
		if service := serviceForPath(r.URL.Path); service != "" {
			if !a.allowServiceRequest(r.Context(), user, service) {
				writeJSON(w, http.StatusForbidden, map[string]any{
					"error":   "service disabled for this account",
					"code":    "service_disabled",
					"service": service,
				})
				return
			}
		}
		if user.MustChangePassword &&
			r.URL.Path != "/api/auth/password" &&
			r.URL.Path != "/api/auth/me" &&
			r.URL.Path != "/api/auth/logout" {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"error": "password change required",
				"code":  "password_change_required",
			})
			return
		}
		a.slideSession(w, r.Context(), credential)
		ctx := context.WithValue(r.Context(), authContextKey{}, user)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (a *authService) requireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := userFromRequest(r)
		if !ok || user.Role != roleAdmin {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin required"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

// rejectGate answers a gate rejection. Navigations get the sign-in page and a
// log line with the reason; assets and API calls keep the compact JSON reply so
// a rejected frame cannot flood the log with one line per asset.
func (a *authService) rejectGate(w http.ResponseWriter, r *http.Request, reason string) {
	if wantsHTMLPage(r) {
		log.Printf("opencode ui gate rejected navigation %s %s: %s (cookie=%t ua=%q referer=%q)",
			r.Method, r.URL.Path, reason, sessionToken(r) != "", r.UserAgent(), r.Referer())
		a.authRequiredPage(w)
		return
	}
	a.unauthorized(w)
}

// sessionGate protects a handler outside the main mux (the OpenCode Desktop UI
// proxy) with the cockpit's app session and, when a service is named, that
// service's permission flag. It never sends a WWW-Authenticate challenge: a
// second browser login on top of the cockpit login is exactly the Basic-auth
// prompt this replaces. Unsafe methods are not CSRF-checked here because the
// upstream UI does not send X-CSRF-Token; the rls_session cookie is
// SameSite=Lax and the proxy is only framed from the same site.
func (a *authService) sessionGate(next http.Handler, service string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := sessionToken(r)
		if token == "" {
			a.rejectGate(w, r, "no session cookie")
			return
		}
		user, err := a.store.sessionUser(r.Context(), token)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				a.rejectGate(w, r, "unknown or expired session")
			} else {
				a.rejectGate(w, r, "session lookup failed: "+err.Error())
			}
			return
		}
		if user.Status != statusActive {
			a.rejectGate(w, r, "user not active")
			return
		}
		if service != "" && !a.allowServiceRequest(r.Context(), user, service) {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"error":   "service disabled for this account",
				"code":    "service_disabled",
				"service": service,
			})
			return
		}
		if user.MustChangePassword {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"error": "password change required",
				"code":  "password_change_required",
			})
			return
		}
		_, cookieErr := r.Cookie(sessionCookie)
		a.slideSession(w, r.Context(), sessionCredential{token: token, fromCookie: cookieErr == nil})
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), authContextKey{}, user)))
	})
}

func (a *authService) setCookies(w http.ResponseWriter, token, csrf string) {
	ttl := time.Duration(a.cfg.SessionTTLHours) * time.Hour
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   a.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(ttl.Seconds()),
	})
	http.SetCookie(w, &http.Cookie{
		Name:     csrfCookie,
		Value:    csrf,
		Path:     "/",
		HttpOnly: false,
		Secure:   a.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(ttl.Seconds()),
	})
}

// slideSession records activity on a live session and, once less than half the
// TTL remains, pushes the expiry out and re-issues the browser cookie with the
// matching Max-Age. A native client sends the token as a header, so it only
// needs the row extended.
func (a *authService) slideSession(w http.ResponseWriter, ctx context.Context, credential sessionCredential) {
	ttl := time.Duration(a.cfg.SessionTTLHours) * time.Hour
	if ttl <= 0 {
		ttl = 168 * time.Hour
	}
	if !a.store.touchSession(ctx, credential.token, ttl) || !credential.fromCookie {
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    credential.token,
		Path:     "/",
		HttpOnly: true,
		Secure:   a.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(ttl.Seconds()),
	})
}

func (a *authService) clearCookies(w http.ResponseWriter) {
	for _, name := range []string{sessionCookie, csrfCookie} {
		http.SetCookie(w, &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			HttpOnly: name == sessionCookie,
			Secure:   a.cfg.CookieSecure,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   -1,
		})
	}
}

func jsonBody(r *http.Request, target any) error {
	defer r.Body.Close()
	decoder := json.NewDecoder(io.LimitReader(r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	return decoder.Decode(target)
}

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Code     string `json:"code"`
}

func (a *authService) loginHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	var body loginRequest
	if err := jsonBody(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid login request"})
		return
	}
	body.Username = strings.TrimSpace(strings.ToLower(body.Username))
	if body.Username == "" || body.Password == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "username and password are required"})
		return
	}
	clientIP := requestIP(r)
	key := body.Username + "|" + clientIP
	if allowed, retry := a.limiter.allow(key, time.Now()); !allowed {
		retrySeconds := int(retry / time.Second)
		if retrySeconds < 1 {
			retrySeconds = 1
		}
		w.Header().Set("Retry-After", strconv.Itoa(retrySeconds))
		a.store.audit(r.Context(), "", "login_failed", body.Username, "rate-limited")
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error": "too many login attempts; try again later", "code": "rate_limited", "retryAfter": retrySeconds,
		})
		return
	}
	user, hash, err := a.store.findUserByUsername(r.Context(), body.Username)
	if err != nil {
		_ = verifyPassword(a.dummyHash, body.Password)
		a.store.audit(r.Context(), "", "login_failed", body.Username, "bad-password")
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid username or password"})
		return
	}
	if !verifyPassword(hash, body.Password) {
		a.store.audit(r.Context(), user.ID, "login_failed", body.Username, "bad-password")
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid username or password"})
		return
	}
	if user.Status != statusActive {
		a.store.audit(r.Context(), user.ID, "login_failed", body.Username, "disabled")
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "account is disabled"})
		return
	}
	// Second factor: the password alone is not a session when TOTP is on.
	if a.totpEnabled(r.Context(), user.ID) {
		if strings.TrimSpace(body.Code) == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "one-time code required", "code": "totp_required"})
			return
		}
		ok, step := a.checkLoginSecondFactor(r.Context(), user.ID, body.Code)
		if !ok {
			a.store.audit(r.Context(), user.ID, "login_failed", body.Username, "bad-code")
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "one-time code is invalid", "code": "totp_invalid"})
			return
		}
		a.commitTOTPStep(r.Context(), user.ID, step)
	}
	a.limiter.reset(key)
	token, csrf, err := a.store.createSession(r.Context(), user.ID, time.Duration(a.cfg.SessionTTLHours)*time.Hour, requestIP(r), r.UserAgent())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not create session"})
		return
	}
	a.store.markLogin(r.Context(), user.ID)
	a.store.audit(r.Context(), user.ID, "login", user.ID, "password login")
	a.setCookies(w, token, csrf)
	response := map[string]any{"user": user, "csrfToken": csrf}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get(nativeClientHeader)), "native") {
		response["token"] = token
	}
	writeJSON(w, http.StatusOK, response)
}

func (a *authService) logoutHandler(w http.ResponseWriter, r *http.Request) {
	if token := sessionToken(r); token != "" {
		a.store.deleteSession(r.Context(), token)
	}
	a.clearCookies(w)
	w.WriteHeader(http.StatusNoContent)
}

func (a *authService) meHandler(w http.ResponseWriter, r *http.Request) {
	user, ok := userFromRequest(r)
	if !ok {
		a.unauthorized(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user":        user,
		"totpEnabled": a.totpEnabled(r.Context(), user.ID),
	})
}

type passwordRequest struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

// adminCheckHandler answers nginx auth_request for admin-only legacy surfaces
// such as the shared WOPI admin root. The session gate in protect has already
// verified the cookie and adminOnly rejects non-admins; a 204 lets nginx proxy
// the request without ever raising a browser Basic-auth challenge.
func (a *authService) adminCheckHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

// whoamiHandler answers nginx auth_request for the forge reverse proxy. The
// response headers carry the identity the proxy injects; the body is a
// convenience for humans and tests. A separate forge name lets a cockpit user
// keep an existing (pre-SSO) forge account.
func (a *authService) whoamiHandler(w http.ResponseWriter, r *http.Request) {
	user, ok := userFromRequest(r)
	if !ok {
		a.unauthorized(w)
		return
	}
	forge := user.Username
	if a.gitea != nil {
		forge = a.gitea.forgeUsername(user.Username)
	}
	h := w.Header()
	h.Set("X-RLS-User", user.Username)
	h.Set("X-RLS-Role", user.Role)
	h.Set("X-RLS-Forge-User", forge)
	h.Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{"username": user.Username, "role": user.Role, "forgeUser": forge})
}

func (a *authService) changePasswordHandler(w http.ResponseWriter, r *http.Request) {
	user, ok := userFromRequest(r)
	if !ok {
		a.unauthorized(w)
		return
	}
	var body passwordRequest
	if err := jsonBody(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	if len(body.NewPassword) < 12 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "new password must be at least 12 characters"})
		return
	}
	_, hash, err := a.store.findUserByUsername(r.Context(), user.Username)
	if err != nil || !verifyPassword(hash, body.CurrentPassword) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "current password is wrong"})
		return
	}
	if err := a.store.setUserPassword(r.Context(), user.ID, body.NewPassword, false); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not change password"})
		return
	}
	// The cockpit password is the forge password; keep them the same credential.
	if services := a.rotateUserServiceSecret(r.Context(), user, body.NewPassword); len(services) > 0 {
		a.store.audit(r.Context(), user.ID, "password-sync", user.ID, "services rotated")
	}
	a.store.audit(r.Context(), user.ID, "password-change", user.ID, "self-service")
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *authService) adminUsersHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		users, err := a.store.listUsers(r.Context())
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not list users"})
			return
		}
		byUser, err := a.store.allUserServices(r.Context())
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read service state"})
			return
		}
		views := make([]adminUserView, 0, len(users))
		for _, user := range users {
			services := byUser[user.ID]
			if services == nil {
				services = a.describeUserServices(r.Context(), user)
			}
			views = append(views, adminUserView{authUser: user, Services: services})
		}
		writeJSON(w, http.StatusOK, map[string]any{"users": views})
	case http.MethodPost:
		a.adminCreateUser(w, r)
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "GET or POST required"})
	}
}

type createUserRequest struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Email       string `json:"email"`
}

func (a *authService) adminCreateUser(w http.ResponseWriter, r *http.Request) {
	actor, _ := userFromRequest(r)
	var body createUserRequest
	if err := jsonBody(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid user request"})
		return
	}
	body.Username = strings.TrimSpace(strings.ToLower(body.Username))
	body.DisplayName = strings.TrimSpace(body.DisplayName)
	body.Email = strings.TrimSpace(body.Email)
	if !validUsername(body.Username) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "username must be 3-32 characters, lowercase letters, digits, '-' or '_'"})
		return
	}
	if body.DisplayName == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "display name is required"})
		return
	}
	// The admin never chooses the first password: the server generates a
	// one-time secret and returns it exactly once.
	tempPassword, err := randomToken(12)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not generate password"})
		return
	}
	if _, _, err := a.store.findUserByUsername(r.Context(), body.Username); err == nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "username already exists"})
		return
	} else if err != sql.ErrNoRows {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not check username"})
		return
	}
	workspace, err := filepathAbsJoin(a.cfg.UsersRoot, filepath.Join(body.Username, "home"))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "invalid workspace"})
		return
	}
	user := authUser{
		Username:           body.Username,
		DisplayName:        body.DisplayName,
		Email:              body.Email,
		Role:               roleUser,
		Status:             statusActive,
		WorkspaceRoot:      workspace,
		MustChangePassword: true,
	}
	if err := a.store.createUser(r.Context(), user, tempPassword); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not create user"})
		return
	}
	created, err := a.store.getUserByUsername(r.Context(), body.Username)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read created user"})
		return
	}
	// One account, every service. A failing service marks itself degraded and
	// stays retryable; it never rolls the cockpit account back.
	services := a.ensureUserServices(r.Context(), created, tempPassword, "")
	a.store.audit(r.Context(), actor.ID, "user-create", created.ID, "provisioned "+created.WorkspaceRoot)
	response := map[string]any{
		"user":              created,
		"temporaryPassword": tempPassword,
		"services":          services,
	}
	var warnings []string
	for _, service := range services {
		if service.Status == serviceStatusDegraded {
			warnings = append(warnings, service.Service+": "+service.Detail)
		}
	}
	if len(warnings) > 0 {
		response["warnings"] = warnings
	}
	if a.cfg.Provisioner == "vmfarm" {
		if key, readErr := os.ReadFile(filepath.Join(hostKeyDir(a.cfg), created.Username)); readErr == nil {
			response["sshPrivateKey"] = string(key)
			response["sshCommand"] = fmt.Sprintf("ssh -i <private-key> %s@%s", created.Username, a.cfg.HostAddr)
		}
	}
	writeJSON(w, http.StatusCreated, response)
}

// adminUserView is a user plus the per-service identity state, so the console
// can show one matrix instead of one row per service.
type adminUserView struct {
	authUser
	Services []userService `json:"services"`
}

// describeUserServices reports the defaults for a user created before the
// fan-out existed, without writing rows.
func (a *authService) describeUserServices(ctx context.Context, user authUser) []userService {
	rows := make([]userService, 0, len(provisionedServices))
	for _, service := range provisionedServices {
		status := serviceStatusOnDemand
		detail := "created on first use"
		switch service {
		case serviceUI:
			status = serviceStatusReady
			detail = "cockpit account"
		case serviceFiles, serviceTerminal:
			status = serviceStatusReady
			detail = "surface flag, no account"
		case serviceHost:
			if a.cfg.Provisioner == "vmfarm" {
				status = serviceStatusReady
				detail = "existing OS account"
			}
		}
		rows = append(rows, userService{
			Service:    service,
			Status:     status,
			Permission: defaultServicePermission(service, user.Role),
			Detail:     detail,
		})
	}
	return rows
}

// adminUserServiceHandler owns retry/disable/enable/permission for one service
// of one user. It is the repair path when a fan-out step failed.
func (a *authService) adminUserServiceHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	actor, _ := userFromRequest(r)
	target, err := a.store.getUser(r.Context(), r.PathValue("id"))
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "user not found"})
		return
	}
	service := r.PathValue("service")
	action := r.PathValue("action")
	validService := false
	for _, known := range provisionedServices {
		if known == service {
			validService = true
			break
		}
	}
	if !validService {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown service"})
		return
	}

	switch action {
	case "retry":
		// Clear the row first so ensureUserService does the work again.
		if row, getErr := a.store.userService(r.Context(), target.ID, service); getErr == nil {
			row.Status = serviceStatusDegraded
			row.Detail = "retry requested"
			a.persistService(r.Context(), target.ID, row)
		}
		var secret string
		if row, getErr := a.store.userService(r.Context(), target.ID, service); getErr == nil && row.Credential != "" {
			secret, _ = a.vault.open(row.Credential)
		}
		row := a.ensureUserService(r.Context(), target, secret, service)
		a.store.audit(r.Context(), actor.ID, "service-retry", target.ID, service+": "+row.Status)
		writeJSON(w, http.StatusOK, map[string]any{"service": row})
	case "disable", "enable":
		status := serviceStatusDisabled
		detail := "disabled by admin"
		row, getErr := a.store.userService(r.Context(), target.ID, service)
		if getErr != nil {
			row = userService{Service: service, Permission: defaultServicePermission(service, target.Role)}
		}
		if action == "enable" {
			status = serviceStatusReady
			detail = "enabled by admin"
			if service == serviceOpenCode || service == serviceOffice || service == serviceVM {
				status = serviceStatusOnDemand
			}
		}
		row.Status = status
		row.Detail = detail
		row.UpdatedAt = nowUTC()
		a.persistService(r.Context(), target.ID, row)
		a.store.audit(r.Context(), actor.ID, "service-"+action, target.ID, service)
		writeJSON(w, http.StatusOK, map[string]any{"service": row})
	case "permission":
		var body struct {
			Permission string `json:"permission"`
		}
		if err := jsonBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
			return
		}
		if err := a.setServicePermission(r.Context(), target, service, body.Permission); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		a.store.audit(r.Context(), actor.ID, "service-permission", target.ID, service+"="+body.Permission)
		row, _ := a.store.userService(r.Context(), target.ID, service)
		writeJSON(w, http.StatusOK, map[string]any{"service": row})
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown action"})
	}
}

func (a *authService) adminUserActionHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	actor, _ := userFromRequest(r)
	targetID := r.PathValue("id")
	action := r.PathValue("action")
	target, err := a.store.getUser(r.Context(), targetID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "user not found"})
		return
	}
	switch action {
	case "disable":
		if target.ID == actor.ID {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "cannot disable your own account"})
			return
		}
		_ = a.store.setUserStatus(r.Context(), target.ID, statusDisabled)
		a.store.deleteUserSessions(r.Context(), target.ID)
		a.disableUserServices(r.Context(), target)
	case "enable":
		_ = a.store.setUserStatus(r.Context(), target.ID, statusActive)
		a.enableUserServices(r.Context(), target)
	case "reset-password":
		temp, err := randomToken(12)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not generate password"})
			return
		}
		if err := a.store.setUserPassword(r.Context(), target.ID, temp, true); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not reset password"})
			return
		}
		a.store.deleteUserSessions(r.Context(), target.ID)
		a.rotateUserServiceSecret(r.Context(), target, temp)
		a.store.audit(r.Context(), actor.ID, "password-reset", target.ID, "admin reset")
		writeJSON(w, http.StatusOK, map[string]any{"temporaryPassword": temp})
		return
	case "set-password":
		// Operator-chosen password (unlike reset-password, which generates a
		// random one). Sessions are kept so the person setting it stays signed
		// in; the forge password is rotated to match.
		var body struct {
			Password string `json:"password"`
		}
		if err := jsonBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
			return
		}
		if len(body.Password) < 12 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "password must be at least 12 characters"})
			return
		}
		if err := a.store.setUserPassword(r.Context(), target.ID, body.Password, false); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not set password"})
			return
		}
		services := a.rotateUserServiceSecret(r.Context(), target, body.Password)
		a.store.audit(r.Context(), actor.ID, "password-set", target.ID, "operator set")
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "services": services})
		return
	case "reset-totp":
		if err := a.store.setTOTP(r.Context(), target.ID, "", false, 0, "[]"); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not reset TOTP"})
			return
		}
		a.store.audit(r.Context(), actor.ID, "totp-reset", target.ID, "admin reset")
		a.store.deleteUserSessions(r.Context(), target.ID)
	case "reset-pin":
		if err := a.store.setEmergencyPin(r.Context(), target.ID, ""); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not clear the emergency PIN"})
			return
		}
		a.store.audit(r.Context(), actor.ID, "pin-reset", target.ID, "admin reset")
		a.store.deleteUserSessions(r.Context(), target.ID)
	case "set-pin":
		var body struct {
			PIN string `json:"pin"`
		}
		if err := jsonBody(r, &body); err != nil || len(body.PIN) != 6 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "a six-digit PIN is required"})
			return
		}
		for _, char := range body.PIN {
			if char < '0' || char > '9' {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "a six-digit PIN is required"})
				return
			}
		}
		hash, err := hashPassword(body.PIN)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not hash the PIN"})
			return
		}
		if err := a.store.setEmergencyPin(r.Context(), target.ID, hash); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not set the emergency PIN"})
			return
		}
		a.store.audit(r.Context(), actor.ID, "pin-set", target.ID, "admin set")
		a.store.deleteUserSessions(r.Context(), target.ID)
	case "archive":
		if target.ID == actor.ID {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "cannot archive your own account"})
			return
		}
		_ = a.store.setUserStatus(r.Context(), target.ID, statusDisabled)
		a.store.deleteUserSessions(r.Context(), target.ID)
		a.disableUserServices(r.Context(), target)
		if err := archiveWorkspace(target.WorkspaceRoot); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not archive workspace: " + err.Error()})
			return
		}
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown action"})
		return
	}
	a.store.audit(r.Context(), actor.ID, "user-"+action, target.ID, target.Username)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

type auditEvent struct {
	ID        string `json:"id"`
	ActorID   string `json:"actorId"`
	Action    string `json:"action"`
	Target    string `json:"target"`
	Detail    string `json:"detail"`
	CreatedAt string `json:"createdAt"`
}

func (a *authService) adminAuditHandler(w http.ResponseWriter, r *http.Request) {
	rows, err := a.store.db.QueryContext(r.Context(), `
		SELECT id, actor_id, action, target, detail, created_at
		FROM audit_events ORDER BY created_at DESC LIMIT 200`)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read audit"})
		return
	}
	defer rows.Close()
	events := []auditEvent{}
	for rows.Next() {
		var event auditEvent
		if err := rows.Scan(&event.ID, &event.ActorID, &event.Action, &event.Target, &event.Detail, &event.CreatedAt); err == nil {
			events = append(events, event)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": events})
}

func bootstrapAdmin(cfg *AuthConfig, username, password string) (string, error) {
	username = strings.TrimSpace(strings.ToLower(username))
	if !validUsername(username) {
		return "", fmt.Errorf("username must be 3-32 characters, lowercase letters, digits, '-' or '_'")
	}
	store, err := openAuthStore(cfg.DBPath)
	if err != nil {
		return "", err
	}
	defer store.close()
	if _, _, err := store.findUserByUsername(context.Background(), username); err == nil {
		return "", fmt.Errorf("user already exists")
	} else if err != sql.ErrNoRows {
		return "", err
	}
	if password == "" {
		password, err = randomToken(12)
		if err != nil {
			return "", err
		}
	}
	user := authUser{
		Username:           username,
		DisplayName:        username,
		Role:               roleAdmin,
		Status:             statusActive,
		WorkspaceRoot:      cfg.AdminWorkspaceRoot,
		MustChangePassword: true,
	}
	if err := store.createUser(context.Background(), user, password); err != nil {
		return "", err
	}
	return password, nil
}

func (a *authService) reposForRequest(r *http.Request) []RepoConfig {
	user, ok := userFromRequest(r)
	if !ok {
		return nil
	}
	if user.Role == roleAdmin {
		return a.adminRepo
	}
	return []RepoConfig{{ID: "home", Label: user.DisplayName + " Home", Root: user.WorkspaceRoot}}
}

func (a *authService) adminOnly(next http.Handler) http.Handler {
	return a.requireAdmin(next)
}

func withAuthCORS(next http.Handler, trusted string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Vary", "Origin")
		origin := r.Header.Get("Origin")
		allowed := isLoopbackOrigin(origin) || (trusted != "" && origin == trusted)
		if allowed {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			if r.Method == http.MethodOptions {
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-CSRF-Token, Last-Event-ID")
				w.Header().Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func parseOrigin(raw string) *url.URL {
	parsed, err := url.Parse(raw)
	if err != nil {
		return nil
	}
	return parsed
}

func (a *authService) trustedOriginOK(raw string) bool {
	if raw == "" {
		return true
	}
	if a.cfg.TrustedOrigin != "" && raw == a.cfg.TrustedOrigin {
		return true
	}
	return isLoopbackOrigin(raw)
}

func filepathAbsJoin(root, name string) (string, error) {
	if root == "" {
		return "", fmt.Errorf("empty root")
	}
	return joinWithin(root, name)
}
