import type { MonitorTarget } from '../types.ts';

/** The only commands the header quick-launcher may run. */
export const MONITOR_COMMANDS = ['htop', 'jtop', 'top'] as const;
export type MonitorCommand = (typeof MONITOR_COMMANDS)[number];

export interface MonitorDraft {
  label: string;
  host: string;
  user: string;
  port: string;
  command: string;
}

export type MonitorValidation =
  | { ok: true; target: MonitorTarget }
  | { ok: false; error: string };

const HOST_PATTERN = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const USER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;

export function isMonitorCommand(value: string): value is MonitorCommand {
  return (MONITOR_COMMANDS as readonly string[]).includes(value);
}

/** Small glob matcher for the config's host -> monitor defaults. */
export function matchHost(pattern: string, host: string): boolean {
  if (!pattern) return false;
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(host);
}

export function resolveMonitorCommand(
  host: string,
  patterns: Array<{ match: string; command: string }> = [],
  requested = 'auto',
): MonitorCommand {
  if (isMonitorCommand(requested)) return requested;
  for (const pattern of patterns) {
    if (isMonitorCommand(pattern.command) && matchHost(pattern.match, host)) return pattern.command;
  }
  return 'htop';
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'monitor';
}

function uniqueId(label: string, existing: MonitorTarget[]): string {
  const base = slug(label);
  const taken = new Set(existing.map(target => target.id));
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

/** Validate a form draft before it can become a shell command. */
export function validateMonitorDraft(
  draft: MonitorDraft,
  patterns: Array<{ match: string; command: string }>,
  existing: MonitorTarget[],
): MonitorValidation {
  const host = draft.host.trim();
  const user = draft.user.trim();
  const rawLabel = draft.label.trim();
  if (host && !HOST_PATTERN.test(host)) {
    return { ok: false, error: 'Host must be a hostname or IPv4 address.' };
  }
  if (user && !USER_PATTERN.test(user)) {
    return { ok: false, error: 'User may only contain letters, digits, dot, underscore and dash.' };
  }
  const portText = draft.port.trim();
  let port = 0;
  if (portText) {
    if (!/^\d{1,5}$/.test(portText)) return { ok: false, error: 'Port must be 1-65535.' };
    port = Number(portText);
    if (port < 1 || port > 65535) return { ok: false, error: 'Port must be 1-65535.' };
  }
  // Empty/0 means the SSH default for a remote target; keep 0 only for local.
  if (host && port === 0) port = 22;
  const command = resolveMonitorCommand(host, patterns, draft.command);
  const label = (rawLabel || host || 'local').slice(0, 40);
  return {
    ok: true,
    target: {
      id: uniqueId(label, existing),
      label,
      host,
      user,
      port,
      command,
      custom: true,
    },
  };
}

/**
 * Build the one-line shell command for a target. Every variable part is
 * validated above and the monitor itself is an allow-listed constant, so the
 * string cannot smuggle additional shell syntax.
 */
export function buildMonitorCommand(target: MonitorTarget): string {
  const command: MonitorCommand = isMonitorCommand(target.command) ? target.command : 'htop';
  if (!target.host) return command;
  const parts = ['ssh', '-t', '-o', 'ConnectTimeout=8'];
  if (target.port && target.port !== 22) parts.push('-p', String(target.port));
  parts.push(target.user ? `${target.user}@${target.host}` : target.host);
  parts.push(`'${command}; exec bash -l'`);
  return parts.join(' ');
}

export function monitorTargetById(targets: MonitorTarget[], id: string): MonitorTarget | undefined {
  return targets.find(target => target.id === id);
}

export function customMonitorTargets(targets: MonitorTarget[]): MonitorTarget[] {
  return targets.filter(target => target.custom === true);
}
