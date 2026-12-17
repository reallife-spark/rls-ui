package main

import (
	"context"
	"testing"
)

func testVMUser(t *testing.T, svc *authService, username, role string) authUser {
	t.Helper()
	user := authUser{
		Username: username, DisplayName: username, Role: role, Status: statusActive,
		WorkspaceRoot: svc.cfg.UsersRoot + "/" + username + "/home",
	}
	if err := svc.store.createUser(context.Background(), user, "password12345"); err != nil {
		t.Fatal(err)
	}
	created, err := svc.store.getUserByUsername(context.Background(), username)
	if err != nil {
		t.Fatal(err)
	}
	return created
}

func TestVMConnectionStoreIsScopedToItsUser(t *testing.T) {
	cfg := testAuthConfig(t)
	cfg.OpenCodeRuntime = opencodeRuntimeSandbox
	svc, err := newAuthService(cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.close()
	alice := testVMUser(t, svc, "alice", roleUser)
	bob := testVMUser(t, svc, "bob", roleUser)
	connection, err := svc.store.createVMConnection(context.Background(), vmConnection{
		UserID: alice.ID, Label: "Work", Kind: "docker", Purpose: "sandbox",
	})
	if err != nil {
		t.Fatal(err)
	}
	list, err := svc.store.listVMConnections(context.Background(), alice.ID)
	if err != nil || len(list) != 1 || list[0].Runtime != "sbx" {
		t.Fatalf("list = %+v, err = %v", list, err)
	}
	if _, err := svc.store.getVMConnection(context.Background(), bob.ID, connection.ID); err == nil {
		t.Fatal("bob must not read alice's connection")
	}
	if err := svc.store.deleteVMConnection(context.Background(), alice.ID, connection.ID); err != nil {
		t.Fatal(err)
	}
}

func TestVMConnectVNCAndDetachClearsActive(t *testing.T) {
	cfg := testAuthConfig(t)
	svc, err := newAuthService(cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.close()
	alice := testVMUser(t, svc, "alice", roleUser)
	connection, err := svc.store.createVMConnection(context.Background(), vmConnection{
		UserID: alice.ID, Label: "Screen", Kind: "vnc", Runtime: "vnc",
	})
	if err != nil {
		t.Fatal(err)
	}
	target, err := svc.vmConnect(context.Background(), alice, connection)
	if err != nil {
		t.Fatal(err)
	}
	if target.Runtime != "vnc" || target.State != "running" {
		t.Fatalf("target = %+v", target)
	}
	active, ok, err := svc.store.getVMActive(context.Background(), alice.ID)
	if err != nil || !ok || active.ConnectionID != connection.ID {
		t.Fatalf("active = %+v, ok = %v, err = %v", active, ok, err)
	}
	if err := svc.vmDetach(context.Background(), alice, active); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := svc.store.getVMActive(context.Background(), alice.ID); ok {
		t.Fatal("detach must clear the active target")
	}
}

func TestAdminSbxTargetsAreRejected(t *testing.T) {
	cfg := testAuthConfig(t)
	svc, err := newAuthService(cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.close()
	admin := testVMUser(t, svc, "owner", roleAdmin)
	connection, err := svc.store.createVMConnection(context.Background(), vmConnection{
		UserID: admin.ID, Label: "Admin", Kind: "docker", Runtime: "sbx",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.vmConnect(context.Background(), admin, connection); err == nil {
		t.Fatal("admin sbx target must be rejected")
	}
}

func TestVMSandboxNameIsAValidSbxName(t *testing.T) {
	name := vmSandboxName("Alice_Test", "vmc_abc_DEF-123456")
	if name == "" || len(name) > 63 {
		t.Fatalf("name = %q", name)
	}
	for _, char := range name {
		if !(char >= 'a' && char <= 'z') && !(char >= '0' && char <= '9') && char != '-' && char != '.' {
			t.Fatalf("invalid character %q in %q", char, name)
		}
	}
}

func TestUserOpencodeUpstreamUsesTheActiveSandboxPort(t *testing.T) {
	cfg := testAuthConfig(t)
	cfg.HostAddr = "10.66.0.3"
	cfg.OpenCodeRuntime = opencodeRuntimeSandbox
	svc, err := newAuthService(cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.close()
	alice := testVMUser(t, svc, "alice", roleUser)
	if _, _, err := svc.userOpencodeUpstream(context.Background(), alice); err == nil {
		t.Fatal("no active target must be an error")
	}
	if err := svc.store.setVMActive(context.Background(), alice.ID, vmTarget{
		ConnectionID: "vmc_abc123", Runtime: "sbx", ExternalName: "rls-alice-abc123",
		State: "running", OpencodePort: 4210, UpdatedAt: "2026-12-09T00:00:00Z",
	}); err != nil {
		t.Fatal(err)
	}
	upstream, _, err := svc.userOpencodeUpstream(context.Background(), alice)
	if err != nil {
		t.Fatal(err)
	}
	if upstream.String() != "http://10.66.0.3:4210" {
		t.Fatalf("upstream = %s", upstream)
	}
}
