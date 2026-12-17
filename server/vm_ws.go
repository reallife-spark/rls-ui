package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// vmVNCWSHandler proxies a per-user full VM's QEMU VNC to noVNC. The VM is
// reached on the vmfarm WireGuard address; the target is looked up from the
// authenticated user's active target, never from the browser-supplied id alone.
func (a *authService) vmVNCWSHandler(trustedOrigin string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sessionUser, ok := userFromRequest(r)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
			return
		}
		id := r.PathValue("id")
		if !vmConnectionIDPattern.MatchString(id) {
			http.Error(w, "invalid connection", http.StatusBadRequest)
			return
		}
		if _, err := a.store.getVMConnection(r.Context(), sessionUser.ID, id); err != nil {
			http.Error(w, "connection not found", http.StatusNotFound)
			return
		}
		target, active, err := a.store.getVMActive(r.Context(), sessionUser.ID)
		if err != nil || !active || target.ConnectionID != id || target.Runtime != "libvirt" || target.VncPort == 0 {
			http.Error(w, "VM is not the active target", http.StatusConflict)
			return
		}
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
		upstream, err := net.DialTimeout("tcp", net.JoinHostPort(target.VncHost, fmt.Sprint(target.VncPort)), 5*time.Second)
		if err != nil {
			_ = conn.Close(websocket.StatusInternalError, "VNC unavailable")
			return
		}
		defer upstream.Close()
		var once sync.Once
		stop := func() { once.Do(cancel) }
		go func() {
			defer stop()
			buffer := make([]byte, 32<<10)
			for {
				count, readErr := upstream.Read(buffer)
				if count > 0 {
					if writeErr := conn.Write(ctx, websocket.MessageBinary, buffer[:count]); writeErr != nil {
						return
					}
				}
				if readErr != nil {
					return
				}
			}
		}()
		for {
			_, data, readErr := conn.Read(ctx)
			if readErr != nil {
				return
			}
			if _, writeErr := upstream.Write(data); writeErr != nil {
				return
			}
		}
	}
}
