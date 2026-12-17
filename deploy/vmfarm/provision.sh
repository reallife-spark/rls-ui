#!/usr/bin/env bash
# Provision the dedicated vmfarm desktop sandbox. Run as root on vmfarm.
set -euo pipefail

VM_NAME="${VM_NAME:-rls-desktop-1}"
BASE_IMAGE="${BASE_IMAGE:-/var/lib/libvirt/images/ubuntu-26.04-server-cloudimg-amd64.img}"
DISK="/var/lib/libvirt/images/${VM_NAME}.qcow2"
SEED="/var/lib/libvirt/images/${VM_NAME}-seed.iso"
KEY_FILE="${SSH_PUBKEY_FILE:-}"
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)

if [ "$(id -u)" -ne 0 ]; then
  echo "run as root" >&2
  exit 1
fi
if [ -z "$KEY_FILE" ] || [ ! -r "$KEY_FILE" ]; then
  echo "SSH_PUBKEY_FILE must point to a readable public key" >&2
  exit 1
fi
if [ ! -r "$BASE_IMAGE" ]; then
  echo "base image not readable: $BASE_IMAGE" >&2
  exit 1
fi
if virsh dominfo "$VM_NAME" >/dev/null 2>&1; then
  echo "domain already defined: $VM_NAME"
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$SCRIPT_DIR/cloud-init/user-data" "$SCRIPT_DIR/cloud-init/meta-data" "$work/"
sed "s|__SSH_PUBKEY__|$(cat "$KEY_FILE")|" "$work/user-data" > "$work/user-data.tmp"
mv "$work/user-data.tmp" "$work/user-data"

if [ ! -f "$DISK" ]; then
  qemu-img create -f qcow2 -F qcow2 -b "$BASE_IMAGE" "$DISK" 20G
fi
chown libvirt-qemu:kvm "$DISK"

genisoimage -quiet -output "$SEED" -volid cidata -joliet -rock "$work/user-data" "$work/meta-data"
chown libvirt-qemu:kvm "$SEED"

virt-install \
  --name "$VM_NAME" \
  --memory 8192 \
  --vcpus 4 \
  --import \
  --disk "path=$DISK,format=qcow2,bus=virtio" \
  --disk "path=$SEED,device=cdrom" \
  --network network=default,model=virtio \
  --graphics vnc,listen=127.0.0.1,port=-1 \
  --video qxl \
  --os-variant ubuntu24.04 \
  --noautoconsole \
  --wait 0

echo "domain $VM_NAME defined; cloud-init will install XFCE and start rls-vnc on 127.0.0.1:5900"
echo "wait for rls-vnc before creating the golden snapshot:"
echo "  virsh snapshot-create-as $VM_NAME golden 'clean desktop'"
