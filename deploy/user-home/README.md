# Hosted per-user Home on vmfarm

One OS account + Home repo per user on the user host (`vmfarm`), with the
cockpit daemon on `raxxar` reading the users root over NFS. Docker Sandboxes
(`sbx`) and full libvirt VMs run on the same host as the Home, so sandbox
workspaces are local (Docker advises against NFS workspaces).

## Host prerequisites (vmfarm)

```bash
sudo apt update
sudo apt install -y python3 rsync git nfs-kernel-server docker-sbx
sudo usermod -aG kvm <each-user>        # the provisioner does this per user
```

`docker-sbx` provides the `sbx` CLI; each user runs `sbx login` once in their
host shell. No Docker Desktop is required.

## Shared template and overlay

```bash
sudo install -d -m 0755 /srv/rls-ui/shared /srv/rls-ui/users
sudo rsync -a --delete /mnt/knowledge/vault_templete/ /srv/rls-ui/shared/vault_templete/
# Operational overlay: bin/home, home_cli, .opencode commands/agents, etc.
sudo rsync -a --delete /path/to/user-home-overlay/ /srv/rls-ui/shared/user-home-overlay/
# Full default skills catalog, linked read-only into each user's Home.
sudo rsync -a --delete /mnt/knowledge/home/05_Knowledge/skills/ /srv/rls-ui/shared/skills/
sudo install -m 0755 deploy/user-home/provision-user.sh /usr/local/bin/rls-provision-user
```

## Daemon SSH key and NFS

On `raxxar`:

```bash
sudo install -d -m 0700 /var/lib/rls-ui/ssh /var/lib/rls-ui/keys
sudo ssh-keygen -t ed25519 -N '' -f /var/lib/rls-ui/ssh/id_ed25519
sudo cat /var/lib/rls-ui/ssh/id_ed25519.pub
# append that public key to raxxaramd@vmfarm:~/.ssh/authorized_keys
# (raxxaramd already has passwordless sudo for virsh/provisioning)
```

On `vmfarm`, the provisioner adds:

```
/srv/rls-ui/users 10.66.0.4(rw,sync,no_subtree_check,no_root_squash)
```

On `raxxar`, mount it at the same path:

```bash
sudo install -d -m 0711 /srv/rls-ui/users
sudo mount -t nfs -o vers=4.2 10.66.0.3:/srv/rls-ui/users /srv/rls-ui/users
echo '10.66.0.3:/srv/rls-ui/users /srv/rls-ui/users nfs vers=4.2,_netdev,noatime 0 0' | sudo tee -a /etc/fstab
```

The export is restricted to the raxxar WireGuard address; per-user directories
stay `0700`. The daemon runs as root and enforces session-to-workspace scoping.

## Creating a user

The admin UI's **Add user** now generates the app password and a per-user SSH
key server-side and shows both once. The daemon:

1. creates the DB account;
2. runs `/usr/local/bin/rls-provision-user` as root on vmfarm over SSH;
3. creates the OS user, Home repo, local git + bare origin, authorized key and
   `kvm` group membership;
4. stores the private key at `/var/lib/rls-ui/keys/<slug>` (0600) and returns it
   once for download.

The user then:

```bash
ssh -i <key> <slug>@10.66.0.3
cd ~/home
./scripts/check.sh
sbx login
```

## Development / local mode

`auth.provisioner` defaults to `local`, which keeps the previous
`/srv/rls-ui/users/<slug>/home` local-template behavior for tests and loopback
development. Set `provisioner` to `vmfarm` only after the host and NFS mount
above are in place.

## Per-user OpenCode

After a user signs in with `sbx login`, connecting a Docker connection:

1. starts the sandbox with `sbx run -d --name rls-<slug>-<id> --cpus 2 --memory 2048m opencode <home>`;
2. starts `opencode serve --hostname 0.0.0.0 --port 4096` inside it;
3. publishes port 4096 on the vmfarm WireGuard address from the 4200–4299 pool;
4. records the port on the active target.

The cockpit's Chat tab calls `/opencode/api/*`; the daemon resolves the active
target and proxies it to `http://10.66.0.3:<port>`. The admin keeps the configured
OpenCode upstream and the full Desktop UI; regular users get the Chat tab only.
If `sbx port publish` cannot bind the WG address, the fallback is an SSH tunnel
from raxxar to the sandbox's loopback port.
