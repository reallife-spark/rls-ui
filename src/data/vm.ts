import { getDaemonRuntime } from './daemon-runtime.ts';
import type { VmConnection } from './vm-connections.ts';

export interface ServerVmConnection {
  id: string;
  label: string;
  kind: 'docker' | 'vm' | 'vnc';
  runtime: 'sbx' | 'libvirt' | 'vnc';
  purpose: string;
  workdir: string;
  cpus: number;
  memoryMb: number;
}

export interface VmTarget {
  connectionId: string;
  runtime: string;
  externalName: string;
  state: string;
  detail?: string;
  vncHost?: string;
  vncPort?: number;
  sshHost?: string;
  sshUser?: string;
  updatedAt?: string;
}

function base(): string {
  return getDaemonRuntime().baseUrl.replace(/\/+$/, '');
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T | null> {
  const root = base();
  if (!root) return null;
  try {
    const response = await fetch(`${root}${path}`, { credentials: 'include', ...init });
    if (!response.ok) return null;
    return await response.json() as T;
  } catch {
    return null;
  }
}

export function vmRuntimeFor(kind: VmConnection['kind']): 'sbx' | 'libvirt' | 'vnc' {
  if (kind === 'docker') return 'sbx';
  if (kind === 'vm') return 'libvirt';
  return 'vnc';
}

export async function listVmConnections(): Promise<ServerVmConnection[]> {
  const payload = await api<{ connections: ServerVmConnection[] }>('/api/vm/connections');
  return payload?.connections ?? [];
}

export async function saveVmConnection(connection: VmConnection): Promise<ServerVmConnection | null> {
  const body = {
    id: connection.id,
    label: connection.label,
    kind: connection.kind,
    runtime: vmRuntimeFor(connection.kind),
    purpose: connection.purpose,
    workdir: connection.workdir ?? '',
    cpus: 2,
    memoryMb: 2048,
  };
  const updated = await api<{ connection: ServerVmConnection }>('/api/vm/connections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (updated) return updated.connection;
  const created = await api<{ connection: ServerVmConnection }>('/api/vm/connections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, id: undefined }),
  });
  return created?.connection ?? null;
}

export async function deleteVmConnection(id: string): Promise<boolean> {
  const root = base();
  if (!root) return false;
  try {
    const response = await fetch(`${root}/api/vm/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function connectVm(id: string): Promise<VmTarget | null> {
  const payload = await api<{ target: VmTarget }>(`/api/vm/connections/${encodeURIComponent(id)}/connect`, { method: 'POST' });
  return payload?.target ?? null;
}

export async function detachVm(id: string): Promise<boolean> {
  const payload = await api<{ ok: boolean }>(`/api/vm/connections/${encodeURIComponent(id)}/detach`, { method: 'POST' });
  return payload?.ok === true;
}

export async function fetchVmActive(): Promise<{ target: VmTarget | null; runtime: string } | null> {
  return api<{ target: VmTarget | null; runtime: string }>('/api/vm/active');
}
