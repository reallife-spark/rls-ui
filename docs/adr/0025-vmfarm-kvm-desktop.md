# ADR 0025: vmfarm KVM desktop sandbox

- Status: Accepted
- Date: 2026-12-03
- Supersedes in part: ADR 0019 decision 4 (local Docker Desktop sandboxes)
- Preserves: ADR 0019's daemon-owned noVNC transport, human/AI input arbitration, attribution ledger and private-bind posture.

## Context

ADR 0019 used Docker containers on `raxxar` for the Desktop workspace. The user
wants the sandbox to be a snapshot-revertible KVM guest on `vmfarm`, so the
workspace can be returned to a known clean state independently of the daemon
host.

`vmfarm` already runs `sparknet-node-0003`, which belongs to SparkNet. It has no
desktop session, VNC device or snapshot and must not be repurposed as the
cockpit sandbox.

## Decision

- Provision a dedicated `rls-desktop-1` guest on `vmfarm`: Ubuntu 26.04 cloud
  image, 4 vCPU, 8 GiB RAM, 20 GiB qcow2, XFCE and x11vnc.
- Keep VNC bound to the guest's `127.0.0.1:5900`. Reach it through an SSH tunnel
  on `raxxar` (`127.0.0.1:15901`) using `raxxaramd` as the jump host, because the
  guest sits behind vmfarm's libvirt NAT.
- Add a `libvirt` desktop runtime to the daemon. It starts/stops the domain and
  creates/reverts snapshots over SSH + `virsh`; it never exposes a VNC port on
  the LAN.
- Use the `golden` snapshot as the clean baseline. The cockpit's existing
  snapshot/restore routes remain the user-facing contract.
- Keep the Docker runtime in the code for other deployments, but the shipped
  `config/desktop.json` selects `libvirt` and points at `vmfarm`.

## Consequences

- The sandbox's lifecycle is independent of raxxar's Docker daemon and can be
  reverted even after destructive work.
- The daemon needs SSH access to `vmfarm` and a loopback tunnel service; both
  are explicit operational dependencies.
- The guest does not bind-mount the Home repo. It is a separate workspace, not
  a shared-repo container. Use Files/Studio or the VM's own tools for work
  inside it.
- `sparknet-node-0003` remains untouched.

## Verification

- `virsh snapshot-list rls-desktop-1` shows `golden`.
- A file created in the guest disappears after `virsh snapshot-revert ...
  golden --running`.
- `127.0.0.1:15901` answers `RFB 003.008` on raxxar.
- `/api/desktop/sandboxes` returns the loopback proxy and the daemon serves
  `/ws/desktop/desk-1`.
- A second VM or a public VNC listener is not created.

## Amendment 2026-12-10 — all compute lives on vmfarm

The KVM desktop was already on vmfarm; the Docker side was not. The daemon's Docker
sandbox and the per-user agent containers now run there too:

- `RLS_DOCKER=/usr/local/bin/rls-docker-vmfarm` runs the docker CLI on vmfarm over the
  provisioning key, so no workload container is created on the daemon host.
- `desktop.publishHost`/`dialHost` name `10.66.0.3`; the VNC port is published on the
  WireGuard address and the daemon dials it there.
- The images must be built for amd64 on vmfarm (`opencode-image.Dockerfile`,
  `desktop-image.Dockerfile`); the daemon host is arm64 and its images exit with an
  exec-format error on vmfarm.
- A cached sandbox whose port stops answering is recreated on the next connect.

Verified: `GET /api/desktop/sandboxes` and `POST /api/desktop/connect` create
`rls-desktop-desk-1` on vmfarm with no duplicate on a daemon restart, the RFB banner is
reachable at `10.66.0.3:15901`, and `/ws/desktop/desk-1` upgrades with a session (401
anonymous).
