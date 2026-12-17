# vmfarm desktop sandbox

The cockpit Desktop workspace uses a dedicated KVM guest on `vmfarm`:

| Item | Value |
|---|---|
| VM | `rls-desktop-1` |
| Host | `vmfarm` / `raxxaramd` |
| Guest | Ubuntu 26.04 cloud image, XFCE, x11vnc |
| Resources | 4 vCPU, 8 GiB RAM, 20 GiB qcow2 |
| VNC | guest `127.0.0.1:5900` |
| Tunnel | raxxar `127.0.0.1:15901` → vmfarm jump → guest `5900` |
| Golden snapshot | `golden` |
| Daemon config | `config/desktop.json` |

The VM is separate from `sparknet-node-0003`. Do not reuse the SparkNet node
for the desktop sandbox.

## Provision

On vmfarm as root:

```bash
SSH_PUBKEY_FILE=/path/to/raxxar.pub bash provision.sh
```

The cloud image installs XFCE and starts `rls-vnc.service`. After
`cloud-init status --long` reports done and the guest answers SSH, create the
golden snapshot:

```bash
virsh snapshot-create-as rls-desktop-1 golden "clean rls desktop workspace" --atomic
virsh snapshot-list rls-desktop-1
```

## Tunnel

Install `rls-vmfarm-vnc-tunnel.service` on raxxar. It connects through the
`raxxaramd` SSH alias, because the guest network is behind vmfarm's libvirt NAT.
The tunnel binds only `127.0.0.1:15901`; the daemon proxies that loopback port
to the browser over `/ws/desktop/{id}`.

```bash
sudo install -m 0644 rls-vmfarm-vnc-tunnel.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now rls-vmfarm-vnc-tunnel.service
printf '' | timeout 2 nc 127.0.0.1 15901 | head -c 12   # RFB 003.008
```

## Revert

The cockpit calls the daemon's snapshot/restore routes. For a manual check:

```bash
virsh snapshot-revert rls-desktop-1 golden --running
```

A revert is destructive to the current guest state; the golden snapshot stays
the clean baseline.
