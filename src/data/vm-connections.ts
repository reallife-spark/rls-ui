// Pure VM connection model, ported from the rls-mobile cockpit. No secrets are
// stored; VNC credentials stay ephemeral and daemon-held.

export type VmConnectionKind = 'docker' | 'vm' | 'vnc';

export interface VmEnvProfile {
  id: string;
  label: string;
  values: Record<string, string>;
}

export interface VmConnection {
  id: string;
  label: string;
  kind: VmConnectionKind;
  purpose: string;
  repoId?: string;
  workdir?: string;
  envProfileId?: string;
  createdAt: number;
  lastUsedAt?: number;
}

export interface VmConnectionInput {
  id?: string;
  label?: string;
  kind?: VmConnectionKind;
  purpose?: string;
  repoId?: string;
  workdir?: string;
  envProfileId?: string;
  createdAt?: number;
  lastUsedAt?: number;
}

const KINDS: readonly VmConnectionKind[] = ['docker', 'vm', 'vnc'];
const STORAGE_KEY = 'rls-ui:vm-connections';

function asRecord(value: unknown): Record<string, unknown> | null {
  return !!value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionalText(value: unknown): string | undefined {
  const trimmed = text(value);
  return trimmed ? trimmed : undefined;
}

function kindOf(value: unknown): VmConnectionKind {
  return KINDS.includes(value as VmConnectionKind) ? value as VmConnectionKind : 'docker';
}

export function normalizeVmConnection(input: VmConnectionInput, now = Date.now()): VmConnection | null {
  const id = text(input.id);
  const label = text(input.label);
  if (!id || !label) return null;
  return {
    id,
    label,
    kind: kindOf(input.kind),
    purpose: text(input.purpose) || defaultPurpose(kindOf(input.kind)),
    ...(optionalText(input.repoId) ? { repoId: optionalText(input.repoId) } : {}),
    ...(optionalText(input.workdir) ? { workdir: optionalText(input.workdir) } : {}),
    ...(optionalText(input.envProfileId) ? { envProfileId: optionalText(input.envProfileId) } : {}),
    createdAt: typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : now,
    ...(typeof input.lastUsedAt === 'number' && Number.isFinite(input.lastUsedAt) ? { lastUsedAt: input.lastUsedAt } : {}),
  };
}

export function normalizeVmConnections(value: unknown, now = Date.now()): VmConnection[] {
  if (!Array.isArray(value)) return [];
  const out: VmConnection[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const connection = normalizeVmConnection(record as VmConnectionInput, now);
    if (!connection || seen.has(connection.id)) continue;
    seen.add(connection.id);
    out.push(connection);
  }
  return out;
}

export function defaultPurpose(kind: VmConnectionKind): string {
  if (kind === 'docker') return 'Managed container';
  if (kind === 'vm') return 'Managed VM';
  return 'VNC control (visual)';
}

export function createVmConnection(input: VmConnectionInput, now = Date.now()): VmConnection | null {
  return normalizeVmConnection({
    ...input,
    id: text(input.id) || `vmc_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now,
  }, now);
}

export function upsertVmConnection(connections: readonly VmConnection[], input: VmConnectionInput, now = Date.now()): VmConnection[] {
  const next = createVmConnection(input, now) ?? normalizeVmConnection(input, now);
  if (!next) return [...connections];
  const index = connections.findIndex(connection => connection.id === next.id);
  if (index < 0) return [...connections, next];
  const copy = [...connections];
  copy[index] = { ...copy[index], ...next, createdAt: copy[index].createdAt };
  return copy;
}

export function removeVmConnection(connections: readonly VmConnection[], id: string): VmConnection[] {
  return connections.filter(connection => connection.id !== id);
}

export function markVmConnectionUsed(connections: readonly VmConnection[], id: string, now = Date.now()): VmConnection[] {
  return connections.map(connection => connection.id === id ? { ...connection, lastUsedAt: now } : connection);
}

export function sortVmConnections(connections: readonly VmConnection[]): VmConnection[] {
  return [...connections].sort((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt));
}

export function redactVmConnectionForLog(connection: VmConnection): Record<string, unknown> {
  return { id: connection.id, label: connection.label, kind: connection.kind, purpose: connection.purpose };
}

/** Env profiles never carry secrets; secret-looking keys are dropped. */
export function normalizeEnvProfiles(value: unknown): VmEnvProfile[] {
  if (!Array.isArray(value)) return [];
  const out: VmEnvProfile[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const id = text(record.id);
    const label = text(record.label);
    if (!id || !label || seen.has(id)) continue;
    const values: Record<string, string> = {};
    const raw = asRecord(record.values);
    if (raw) {
      for (const [key, value] of Object.entries(raw)) {
        const name = text(key);
        if (name && !/secret|token|password|key/i.test(name)) values[name] = typeof value === 'string' ? value : '';
      }
    }
    seen.add(id);
    out.push({ id, label, values });
  }
  return out;
}

/** Local storage is optional (tests, SSR); a bad payload resets to empty. */
export function loadVmConnections(storage: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage === 'undefined' ? null : localStorage): VmConnection[] {
  if (!storage) return [];
  try {
    return normalizeVmConnections(JSON.parse(storage.getItem(STORAGE_KEY) || '[]'));
  } catch {
    return [];
  }
}

export function saveVmConnections(connections: readonly VmConnection[], storage: Pick<Storage, 'setItem'> | null | undefined = typeof localStorage === 'undefined' ? null : localStorage): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(connections));
  } catch {
    // A full or blocked storage keeps the in-memory list usable.
  }
}
