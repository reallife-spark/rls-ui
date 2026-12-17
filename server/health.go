package main

import (
	"encoding/json"
	"net/http"
)

const version = "0.1.0"

// capabilities grows as feature endpoints land; F02 adds the filesystem seam.
var capabilities = []string{"files", "graph", "pty"}

type healthResponse struct {
	OK            bool     `json:"ok"`
	Version       string   `json:"version"`
	Capabilities  []string `json:"capabilities"`
	OpenCodeUIURL string   `json:"opencodeUiUrl,omitempty"`
	// OpenCodeUIPublicURL is the address a remote browser should frame. Local
	// browsers keep the loopback proxy; a deployment serves the cockpit and the
	// UI from different origins, so the client picks by page origin.
	OpenCodeUIPublicURL string `json:"opencodeUiPublicUrl,omitempty"`
}

// opencodeUIURL is set only when the dedicated UI proxy listener starts.
var opencodeUIURL string

// opencodeUIPublicURL mirrors opencode.uiUrl from config; empty means "same as
// the loopback address".
var opencodeUIPublicURL string

func healthHandler(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(healthResponse{
		OK:            true,
		Version:       version,
		Capabilities:  capabilities,
		OpenCodeUIURL:       opencodeUIURL,
		OpenCodeUIPublicURL: opencodeUIPublicURL,
	})
}
