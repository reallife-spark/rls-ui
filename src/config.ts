import type { DeepPartial, RlsConfig } from './types.ts';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Deep-merge a checked-in baseline with local overrides; arrays are replaced wholesale. */
export function mergeConfig<T extends object>(base: T, override?: DeepPartial<T> | Partial<T>): T {
  if (!override) return structuredClone(base);
  const result: Record<string, unknown> = structuredClone(base) as Record<string, unknown>;
  for (const [key, value] of Object.entries(override)) {
    const current = result[key];
    if (isPlainObject(value) && isPlainObject(current)) {
      result[key] = mergeConfig(current, value as DeepPartial<Record<string, unknown>>);
    } else if (value !== undefined) {
      result[key] = structuredClone(value);
    }
  }
  return result as T;
}

/** Resolve a workspace name, falling back to the configured active workspace. */
export function resolveWorkspace(config: RlsConfig, name?: string) {
  return (name && config.workspaces[name]) || config.workspaces[config.active] || Object.values(config.workspaces)[0];
}
