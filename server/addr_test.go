package main

import (
	"errors"
	"net"
	"testing"
)

func TestResolveAddrDefaultsToLoopback(t *testing.T) {
	got, err := resolveAddr("")
	if err != nil {
		t.Fatalf("resolveAddr(empty): %v", err)
	}
	if got != "127.0.0.1:8787" {
		t.Errorf("addr = %q, want 127.0.0.1:8787", got)
	}
}

func TestResolveAddrAcceptsLoopbackHosts(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"localhost:9000", "localhost:9000"},
		{"[::1]:9000", "[::1]:9000"},
	} {
		got, err := resolveAddr(tc.in)
		if err != nil {
			t.Errorf("resolveAddr(%q): %v", tc.in, err)
			continue
		}
		if got != tc.want {
			t.Errorf("resolveAddr(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestResolveAddrRejectsNonLoopbackHosts(t *testing.T) {
	for _, in := range []string{"0.0.0.0:8787", ":8787", "192.168.178.21:8787"} {
		if _, err := resolveAddr(in); err == nil {
			t.Errorf("resolveAddr(%q) succeeded, want non-loopback rejection", in)
		}
	}
}

func TestResolveAddrWithModeAllowsPrivateBind(t *testing.T) {
	for _, in := range []string{"10.66.0.5:8787", "192.168.178.21:8787", "[fd00::1]:8787"} {
		if _, err := resolveAddrWithMode(in, true); err != nil {
			t.Errorf("resolveAddrWithMode(%q) rejected a private bind: %v", in, err)
		}
	}
}

func TestResolveAddrWithModeStillRejectsPublicAndWildcard(t *testing.T) {
	for _, in := range []string{"0.0.0.0:8787", ":8787", "8.8.8.8:8787", "1.1.1.1:8787"} {
		if _, err := resolveAddrWithMode(in, true); err == nil {
			t.Errorf("resolveAddrWithMode(%q) accepted a non-private bind", in)
		}
	}
}

func TestIsLoopbackHostVerifiesNameResolution(t *testing.T) {
	original := lookupHostIPs
	defer func() { lookupHostIPs = original }()

	lookupHostIPs = func(string) ([]net.IP, error) { return []net.IP{net.ParseIP("192.168.178.21")}, nil }
	if isLoopbackHost("localhost") {
		t.Error("a hostname resolving to a routable address was accepted as loopback")
	}

	lookupHostIPs = func(string) ([]net.IP, error) { return nil, errors.New("resolver unavailable") }
	if isLoopbackHost("localhost") {
		t.Error("a hostname that cannot be resolved was accepted as loopback")
	}

	lookupHostIPs = func(string) ([]net.IP, error) {
		return []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")}, nil
	}
	if !isLoopbackHost("localhost") {
		t.Error("a hostname resolving only to loopback addresses was rejected")
	}
}

func TestResolveAddrRejectsLoopbackNameWithRoutableResolution(t *testing.T) {
	original := lookupHostIPs
	defer func() { lookupHostIPs = original }()
	lookupHostIPs = func(string) ([]net.IP, error) { return []net.IP{net.ParseIP("192.168.178.21")}, nil }

	if _, err := resolveAddr("localhost:9000"); err == nil {
		t.Error("resolveAddr accepted localhost despite a routable resolution")
	}
}
