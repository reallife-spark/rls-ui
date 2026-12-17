package main

import (
	"fmt"
	"net"
)

const defaultAddr = "127.0.0.1:8787"

var lookupHostIPs = net.LookupIP

// isLoopbackHost accepts only loopback literals or names that resolve solely
// to loopback addresses, so the daemon cannot be bound to a routable interface
// through a stale or hostile hosts-file entry.
func isLoopbackHost(host string) bool {
	if host == "" {
		return false
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsLoopback()
	}
	ips, err := lookupHostIPs(host)
	if err != nil || len(ips) == 0 {
		return false
	}
	for _, ip := range ips {
		if !ip.IsLoopback() {
			return false
		}
	}
	return true
}

func resolveAddr(raw string) (string, error) {
	return resolveAddrWithMode(raw, false)
}

// resolveAddrWithMode allows a private/VPN bind only in authenticated hosted
// mode. Loopback is always allowed; public and wildcard addresses never are.
func resolveAddrWithMode(raw string, allowPrivate bool) (string, error) {
	if raw == "" {
		return defaultAddr, nil
	}
	host, port, err := net.SplitHostPort(raw)
	if err != nil {
		return "", fmt.Errorf("invalid address %q: %w", raw, err)
	}
	if port == "" {
		return "", fmt.Errorf("invalid address %q: missing port", raw)
	}
	if !allowedBindHost(host, allowPrivate) {
		return "", fmt.Errorf("refusing bind address %q", raw)
	}
	return raw, nil
}

func allowedBindHost(host string, allowPrivate bool) bool {
	if isLoopbackHost(host) {
		return true
	}
	if !allowPrivate {
		return false
	}
	if ip := net.ParseIP(host); ip != nil {
		return isPrivateBindIP(ip)
	}
	ips, err := lookupHostIPs(host)
	if err != nil || len(ips) == 0 {
		return false
	}
	for _, ip := range ips {
		if !isPrivateBindIP(ip) {
			return false
		}
	}
	return true
}

func isPrivateBindIP(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
}
