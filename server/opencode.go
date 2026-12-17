package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
)

// OpenCodeConfig is the daemon-side location of the optional live agent server.
// The browser reaches it through this daemon, never at a hardcoded address.
type OpenCodeConfig struct {
	BaseURL     string `json:"baseUrl"`
	UIProxyAddr string `json:"uiProxyAddr"`
	// UIURL is the address a remote browser should frame. The loopback proxy
	// address stays advertised separately so a local cockpit keeps 127.0.0.1.
	UIURL string `json:"uiUrl"`
}

// parseOpenCodeUpstream accepts only loopback HTTP origins. Hostnames must
// resolve solely to loopback IPs, matching the daemon's own bind discipline.
func parseOpenCodeUpstream(raw string) (*url.URL, error) {
	return parseLoopbackUpstream(raw, "opencode")
}

// loadOpenCodeUpstream reads only the opencode section. A missing config or an
// empty baseUrl keeps the capability absent and the browser on its fallback.
func loadOpenCodeUpstream(path string) (*url.URL, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read daemon config: %w", err)
	}
	var cfg struct {
		OpenCode OpenCodeConfig `json:"opencode"`
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse daemon config: %w", err)
	}
	return parseOpenCodeUpstream(cfg.OpenCode.BaseURL)
}

// parseOpenCodeUIAddr validates the dedicated UI proxy listener. Empty disables
// the proxy; any non-empty value must be a loopback host:port.
func parseOpenCodeUIAddr(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	host, port, err := net.SplitHostPort(raw)
	if err != nil {
		return "", fmt.Errorf("invalid opencode uiProxyAddr %q: %w", raw, err)
	}
	if port == "" {
		return "", fmt.Errorf("invalid opencode uiProxyAddr %q: missing port", raw)
	}
	if !isLoopbackHost(host) {
		return "", fmt.Errorf("refusing non-loopback opencode uiProxyAddr %q", raw)
	}
	return raw, nil
}

// loadOpenCodeUIAddr reads only the opencode.uiProxyAddr setting. A missing
// config or an empty value keeps the UI proxy disabled.
func loadOpenCodeUIAddr(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", fmt.Errorf("read daemon config: %w", err)
	}
	var cfg struct {
		OpenCode OpenCodeConfig `json:"opencode"`
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return "", fmt.Errorf("parse daemon config: %w", err)
	}
	return parseOpenCodeUIAddr(cfg.OpenCode.UIProxyAddr)
}

// parseOpenCodeUIURL validates the optional advertised UI origin. It must be an
// absolute http(s) URL without credentials, so a remote pane can frame it.
func parseOpenCodeUIURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("invalid opencode uiUrl %q: %w", raw, err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", fmt.Errorf("invalid opencode uiUrl %q: scheme must be http or https", raw)
	}
	if parsed.Host == "" || parsed.User != nil {
		return "", fmt.Errorf("invalid opencode uiUrl %q: need a host and no credentials", raw)
	}
	return parsed.String(), nil
}

// loadOpenCodeUIURL reads only the opencode.uiUrl setting. Empty leaves the
// loopback proxy as the only advertised address.
func loadOpenCodeUIURL(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", fmt.Errorf("read daemon config: %w", err)
	}
	var cfg struct {
		OpenCode OpenCodeConfig `json:"opencode"`
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return "", fmt.Errorf("parse daemon config: %w", err)
	}
	return parseOpenCodeUIURL(cfg.OpenCode.UIURL)
}

// opencodeUIHandler serves the OpenCode web UI from its own loopback origin.
// The UI assumes it owns the origin root, so every path is proxied unchanged:
// the document, hashed assets, icons, manifest, service worker and API/SSE.
// Basic auth is injected here; the browser never holds the server password.
func opencodeUIHandler(upstream *url.URL, password string) http.Handler {
	origin := upstream.Scheme + "://" + upstream.Host
	proxy := &httputil.ReverseProxy{
		Director: func(request *http.Request) {
			request.URL.Scheme = upstream.Scheme
			request.URL.Host = upstream.Host
			request.Host = upstream.Host
			// The proxy is same-origin with the embedded UI. Present the
			// upstream's own origin so its same-origin checks keep working.
			request.Header.Set("Origin", origin)
			if password != "" {
				request.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("opencode:"+password)))
			}
		},
		FlushInterval: -1,
		ModifyResponse: func(response *http.Response) error {
			// An absolute redirect to the upstream origin would send the
			// browser out of the proxy; make it relative again.
			if location := response.Header.Get("Location"); location != "" {
				if target, err := url.Parse(location); err == nil && target.Scheme == upstream.Scheme && target.Host == upstream.Host {
					response.Header.Set("Location", target.RequestURI())
				}
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "opencode ui upstream unavailable: " + err.Error()})
		},
	}
	return proxy
}

// opencodeHandler strips the daemon prefix and streams the upstream API,
// including SSE, through the same mux-wide loopback CORS policy.
// opencodeHandlerFor resolves the upstream and its Basic password per request:
// the admin uses the configured server, a hosted user their own instance.
func opencodeHandlerFor(resolve func(*http.Request) (*url.URL, string, error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstream, password, err := resolve(r)
		if err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error()})
			return
		}
		opencodeHandlerWithAuth(upstream, password).ServeHTTP(w, r)
	})
}

// opencodeUIHandlerFor resolves the framed UI upstream per request and caches
// one proxy per upstream so the frame does not rebuild it for every asset.
func opencodeUIHandlerFor(resolve func(*http.Request) (*url.URL, string, error)) http.Handler {
	var mu sync.Mutex
	proxies := map[string]http.Handler{}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstream, password, err := resolve(r)
		if err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error()})
			return
		}
		key := upstream.String() + "|" + password
		mu.Lock()
		handler, ok := proxies[key]
		if !ok {
			handler = opencodeUIHandler(upstream, password)
			proxies[key] = handler
		}
		mu.Unlock()
		handler.ServeHTTP(w, r)
	})
}

func opencodeHandler(upstream *url.URL) http.Handler {
	return opencodeHandlerWithAuth(upstream, "")
}

// opencodeHandlerWithAuth injects the per-user Basic credential on the proxied
// hop, so the browser never holds an instance password.
func opencodeHandlerWithAuth(upstream *url.URL, password string) http.Handler {
	proxy := &httputil.ReverseProxy{
		Director: func(request *http.Request) {
			request.URL.Scheme = upstream.Scheme
			request.URL.Host = upstream.Host
			request.URL.Path = strings.TrimPrefix(request.URL.Path, "/opencode")
			request.URL.RawPath = ""
			request.Host = upstream.Host
			if password != "" {
				request.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("opencode:"+password)))
			}
		},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "opencode upstream unavailable: " + err.Error()})
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/opencode/api/") {
			http.NotFound(w, r)
			return
		}
		proxy.ServeHTTP(w, r)
	})
}
