package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"

	"github.com/coder/websocket"
)

// wsOriginPatterns returns the hosts the upgrader accepts: loopback ports plus
// the configured cockpit origin when one is set.
func wsOriginPatterns(trustedOrigin string) []string {
	patterns := []string{"127.0.0.1:*", "localhost:*", "\\[::1\\]:*"}
	if parsed, err := url.Parse(trustedOrigin); err == nil && parsed.Host != "" {
		patterns = append(patterns, parsed.Host, parsed.Host+":*")
	}
	return patterns
}

// wsHeaderCredential reports whether the request authenticated with a header
// token rather than the cookie. A browser cannot set a header on a WebSocket
// handshake and cannot attach one cross-site, so such a client does not need an
// Origin check; a cookie client does, or a hostile page could open the socket
// with the user's ambient session (cross-site WebSocket hijacking).
func wsHeaderCredential(r *http.Request) bool {
	credential := sessionCredentialFrom(r)
	return credential.token != "" && !credential.fromCookie
}

// wsProvenIdentity covers the two credentials a browser cannot forge: a header
// token and a redeemed single-use ticket. Both replace the Origin check.
func wsProvenIdentity(r *http.Request) bool {
	return wsHeaderCredential(r) || wsTicketRequest(r)
}

// wsOriginAllowed is the pre-upgrade gate. A header-token client proved itself
// in a way a browser cannot forge, so Origin is not the boundary for it. A
// cookie client (or no auth at all) must come from loopback or the configured
// cockpit origin.
func wsOriginAllowed(r *http.Request, trustedOrigin string) bool {
	if wsProvenIdentity(r) {
		return true
	}
	origin := r.Header.Get("Origin")
	if origin == "" || isLoopbackOrigin(origin) {
		return true
	}
	return trustedOrigin != "" && origin == trustedOrigin
}

// wsAcceptOptions mirrors wsOriginAllowed at the upgrader: a header-token
// client skips the pattern list, everyone else is held to it.
func wsAcceptOptions(r *http.Request, trustedOrigin string) *websocket.AcceptOptions {
	if wsProvenIdentity(r) {
		return &websocket.AcceptOptions{InsecureSkipVerify: true}
	}
	return &websocket.AcceptOptions{OriginPatterns: wsOriginPatterns(trustedOrigin)}
}

// filesWSHandler streams debounced filesystem events to authenticated clients
// and, in no-auth mode, to loopback or trusted-origin browsers.
func filesWSHandler(watcher *repoWatcher, trustedOrigin string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !wsOriginAllowed(r, trustedOrigin) {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		conn, err := websocket.Accept(w, r, wsAcceptOptions(r, trustedOrigin))
		if err != nil {
			return
		}
		defer conn.Close(websocket.StatusNormalClosure, "bye")

		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		go func() {
			for {
				if _, _, err := conn.Read(ctx); err != nil {
					cancel()
					return
				}
			}
		}()

		events, unsubscribe := watcher.subscribe()
		defer unsubscribe()
		for {
			select {
			case event := <-events:
				data, err := json.Marshal(event)
				if err != nil {
					return
				}
				if err := conn.Write(ctx, websocket.MessageText, data); err != nil {
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}
}
