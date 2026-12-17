package main

import (
	"net/http"
	"strings"
	"sync"
	"time"
)

// A WebView cannot attach a header to a WebSocket handshake. The daemon issues
// a single-use, short-lived ticket instead; the client puts it on the WS URL,
// and only a /ws/ upgrade may redeem it. The ticket is never a session: it
// cannot be replayed, it expires in under a minute, and it is bound to one user.

const wsTicketParam = "ticket"

const wsTicketTTL = 45 * time.Second

type wsTicketEntry struct {
	userID  string
	expires time.Time
}

type wsTickets struct {
	mu      sync.Mutex
	entries map[string]wsTicketEntry
}

func newWSTickets() *wsTickets {
	return &wsTickets{entries: map[string]wsTicketEntry{}}
}

func (t *wsTickets) issue(userID string, ttl time.Duration) (string, time.Time, error) {
	token, err := randomToken(24)
	if err != nil {
		return "", time.Time{}, err
	}
	expires := time.Now().Add(ttl)
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	for key, entry := range t.entries {
		if now.After(entry.expires) {
			delete(t.entries, key)
		}
	}
	t.entries[token] = wsTicketEntry{userID: userID, expires: expires}
	return token, expires, nil
}

// redeem consumes the ticket: a leaked URL cannot be replayed.
func (t *wsTickets) redeem(token string) (string, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	entry, ok := t.entries[token]
	if !ok {
		return "", false
	}
	delete(t.entries, token)
	if time.Now().After(entry.expires) {
		return "", false
	}
	return entry.userID, true
}

func wsTicketRequest(r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/ws/") {
		return false
	}
	return strings.TrimSpace(r.URL.Query().Get(wsTicketParam)) != ""
}

// wsTicketUser redeems a ticket for a websocket upgrade only.
func (a *authService) wsTicketUser(r *http.Request) (authUser, bool) {
	if !wsTicketRequest(r) {
		return authUser{}, false
	}
	userID, ok := a.tickets.redeem(r.URL.Query().Get(wsTicketParam))
	if !ok {
		return authUser{}, false
	}
	user, err := a.store.getUser(r.Context(), userID)
	if err != nil || user.Status != statusActive {
		return authUser{}, false
	}
	return user, true
}

// wsTicketHandler mints a ticket for the signed-in user. It is a POST so the
// cookie client needs the CSRF token; a native client uses its header session.
func (a *authService) wsTicketHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	user, ok := userFromRequest(r)
	if !ok {
		a.unauthorized(w)
		return
	}
	ticket, expires, err := a.tickets.issue(user.ID, wsTicketTTL)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not mint a ticket"})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"ticket":    ticket,
		"expiresAt": expires.UTC().Format(time.RFC3339),
	})
}

// SSO bridge for WebViews. A WebView that loads a cockpit-served page needs the
// rls_session cookie, which a native app does not have. The app mints a
// single-use ticket with its token, then opens /ui/sso?ticket=…&to=… on the
// public origin: the daemon redeems it, sets the cookie and redirects, so the
// Gitea and Collabora surfaces are signed in by the same cockpit login.

const ssoTicketPath = "/sso"

func (a *authService) ssoTicketHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	user, ok := userFromRequest(r)
	if !ok {
		a.unauthorized(w)
		return
	}
	ticket, expires, err := a.tickets.issue(user.ID, wsTicketTTL)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not mint a ticket"})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"ticket":    ticket,
		"expiresAt": expires.UTC().Format(time.RFC3339),
	})
}

// ssoHandler redeems the ticket, starts a fresh browser session for the same
// user and redirects to a same-origin path. It is public: the ticket is the
// credential, single use and 45 seconds.
func (a *authService) ssoHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "GET required"})
		return
	}
	ticket := strings.TrimSpace(r.URL.Query().Get(wsTicketParam))
	to := strings.TrimSpace(r.URL.Query().Get("to"))
	if ticket == "" {
		a.unauthorized(w)
		return
	}
	if to == "" || !strings.HasPrefix(to, "/") || strings.HasPrefix(to, "//") || strings.Contains(to, "\\") {
		to = "/ui/"
	}
	userID, ok := a.tickets.redeem(ticket)
	if !ok {
		a.unauthorized(w)
		return
	}
	user, err := a.store.getUser(r.Context(), userID)
	if err != nil || user.Status != statusActive {
		a.unauthorized(w)
		return
	}
	token, csrf, err := a.store.createSession(r.Context(), user.ID, time.Duration(a.cfg.SessionTTLHours)*time.Hour, requestIP(r), r.UserAgent())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not start a session"})
		return
	}
	a.store.audit(r.Context(), user.ID, "sso-bridge", user.ID, "webview")
	a.setCookies(w, token, csrf)
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, to, http.StatusFound)
}
