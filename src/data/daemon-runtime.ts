import type { DaemonStatus } from './daemon.ts';

// A view can mount after the daemon probe resolved, so `daemon:ready` alone is
// not enough. main.ts records the resolved status and base URL here.

export interface DaemonRuntime {
  status: DaemonStatus | null;
  baseUrl: string;
}

let runtime: DaemonRuntime = { status: null, baseUrl: '' };

export function setDaemonRuntime(status: DaemonStatus, baseUrl: string): void {
  runtime = { status: { ...status, capabilities: [...status.capabilities] }, baseUrl: baseUrl.replace(/\/+$/, '') };
}

export function getDaemonRuntime(): DaemonRuntime {
  return runtime;
}

export function daemonCapability(name: string): boolean {
  return runtime.status?.capabilities.includes(name) === true;
}
