package main

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
	"time"
)

func vmSessionUser(r *http.Request) (authUser, bool) {
	return userFromRequest(r)
}

func (a *authService) vmConnectionsHandler(w http.ResponseWriter, r *http.Request) {
	sessionUser, ok := vmSessionUser(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	switch r.Method {
	case http.MethodGet:
		connections, err := a.store.listVMConnections(r.Context(), sessionUser.ID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not list connections"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"connections": connections})
	case http.MethodPost:
		var body vmConnection
		if err := jsonBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid connection"})
			return
		}
		body.UserID = sessionUser.ID
		if body.ID != "" {
			if !vmConnectionIDPattern.MatchString(body.ID) {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid connection id"})
				return
			}
			if _, err := a.store.getVMConnection(r.Context(), sessionUser.ID, body.ID); err != nil {
				writeJSON(w, http.StatusNotFound, map[string]string{"error": "connection not found"})
				return
			}
			if err := a.store.updateVMConnection(r.Context(), body); err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not update connection"})
				return
			}
			updated, _ := a.store.getVMConnection(r.Context(), sessionUser.ID, body.ID)
			writeJSON(w, http.StatusOK, map[string]any{"connection": updated})
			return
		}
		created, err := a.store.createVMConnection(r.Context(), body)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{"connection": created})
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "GET or POST required"})
	}
}

func (a *authService) vmConnectionActionHandler(w http.ResponseWriter, r *http.Request) {
	sessionUser, ok := vmSessionUser(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	id := r.PathValue("id")
	action := r.PathValue("action")
	if !vmConnectionIDPattern.MatchString(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid connection id"})
		return
	}
	connection, err := a.store.getVMConnection(r.Context(), sessionUser.ID, id)
	if err == sql.ErrNoRows {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "connection not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read connection"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	switch action {
	case "connect":
		target, err := a.vmConnect(ctx, sessionUser, connection)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		a.store.audit(r.Context(), sessionUser.ID, "vm-connect", connection.ID, target.ExternalName)
		writeJSON(w, http.StatusOK, map[string]any{"target": target})
	case "detach":
		state, active, _ := a.store.getVMActive(r.Context(), sessionUser.ID)
		if active && state.ConnectionID == connection.ID {
			if err := a.vmDetach(ctx, sessionUser, state); err != nil {
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
				return
			}
		}
		a.store.audit(r.Context(), sessionUser.ID, "vm-detach", connection.ID, "")
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown action"})
	}
}

func (a *authService) vmConnectionDeleteHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "DELETE required"})
		return
	}
	sessionUser, ok := vmSessionUser(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	id := r.PathValue("id")
	if !vmConnectionIDPattern.MatchString(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid connection id"})
		return
	}
	connection, err := a.store.getVMConnection(r.Context(), sessionUser.ID, id)
	if err == sql.ErrNoRows {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "connection not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read connection"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	if connection.Runtime == "sbx" {
		_ = a.sbxRemove(ctx, sessionUser, vmSandboxName(sessionUser.Username, connection.ID))
	}
	if connection.Runtime == "libvirt" {
		_, _ = runHostSSH(ctx, a.cfg, "", "sudo -n /usr/local/bin/rls-vm delete "+shellQuote(vmDomainName(sessionUser.Username, connection.ID))+" "+shellQuote(sessionUser.Username))
	}
	state, active, _ := a.store.getVMActive(r.Context(), sessionUser.ID)
	if active && state.ConnectionID == connection.ID {
		_ = a.store.clearVMActive(r.Context(), sessionUser.ID)
	}
	_ = a.store.deleteVMConnection(r.Context(), sessionUser.ID, id)
	a.store.audit(r.Context(), sessionUser.ID, "vm-delete", id, connection.Label)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *authService) vmActiveHandler(w http.ResponseWriter, r *http.Request) {
	sessionUser, ok := vmSessionUser(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "GET required"})
		return
	}
	target, active, err := a.store.getVMActive(r.Context(), sessionUser.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read target"})
		return
	}
	if !active {
		writeJSON(w, http.StatusOK, map[string]any{"target": nil, "runtime": "host"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"target": target, "runtime": target.Runtime})
}

func vmKindLabel(kind string) string { return strings.TrimSpace(kind) }
