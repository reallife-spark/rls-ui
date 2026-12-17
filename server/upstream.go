package main

import (
	"fmt"
	"net/url"
	"strings"
)

// parseLoopbackUpstream accepts an origin-only http(s) URL whose host resolves
// to loopback. Both optional upstreams (OpenCode, office) share this discipline:
// the daemon has no auth layer, so it must never be a bridge to a remote host.
func parseLoopbackUpstream(raw, label string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("invalid %s baseUrl %q: %w", label, raw, err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return nil, fmt.Errorf("%s baseUrl must be http(s): %q", label, raw)
	}
	if parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, fmt.Errorf("%s baseUrl must not carry credentials, query or fragment: %q", label, raw)
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return nil, fmt.Errorf("%s baseUrl must be an origin: %q", label, raw)
	}
	if !isLoopbackHost(parsed.Hostname()) {
		return nil, fmt.Errorf("refusing non-loopback %s baseUrl %q", label, raw)
	}
	parsed.Path = ""
	return parsed, nil
}
