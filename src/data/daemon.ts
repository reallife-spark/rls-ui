import type { DaemonConfig } from '../types.ts';

export interface DaemonStatus {
  available: boolean;
  version: string;
  capabilities: string[];
  /** Dedicated OpenCode web UI proxy origin, advertised by /health. */
  opencodeUiUrl?: string;
  /** Public UI origin for remote browsers; local pages keep the loopback URL. */
  opencodeUiPublicUrl?: string;
}

export interface DaemonClient {
  status(): DaemonStatus;
  probe(): Promise<DaemonStatus>;
}

interface VerifiedHealthPayload {
  ok: true;
  version: string;
  capabilities: string[];
  opencodeUiUrl?: string;
  opencodeUiPublicUrl?: string;
}

const DEFAULT_TIMEOUT_MS = 800;

const unavailable = (): DaemonStatus => ({ available: false, version: '', capabilities: [] });

/**
 * Pick the daemon base for this page. A local page talks to the loopback
 * daemon directly; a deployed page uses the same-origin nginx seam, which is
 * expressed as a page-relative `publicBaseUrl` (`./daemon`).
 */
export function resolveDaemonConfig<T extends { baseUrl?: string; publicBaseUrl?: string }>(
  config: T | null | undefined,
): T | null | undefined {
  if (!config) return config;
  const hostname = typeof location !== 'undefined' ? location.hostname : '127.0.0.1';
  const loopbackPage = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
  const chosen = !loopbackPage && config.publicBaseUrl ? config.publicBaseUrl : config.baseUrl;
  if (typeof chosen !== 'string') return config;
  const raw = chosen.trim();
  if (!raw) return config;
  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(raw)
    ? raw
    : (() => {
        try {
          return new URL(raw, globalThis.location?.href ?? 'http://127.0.0.1/').href;
        } catch {
          return raw;
        }
      })();
  return { ...config, baseUrl: absolute.replace(/\/$/, '') };
}

function isHealthPayload(value: unknown): value is VerifiedHealthPayload {
  if (!value || typeof value !== 'object') return false;
  const payload = value as Record<string, unknown>;
  return payload.ok === true &&
    typeof payload.version === 'string' && payload.version.length > 0 &&
    Array.isArray(payload.capabilities) &&
    payload.capabilities.every(capability => typeof capability === 'string') &&
    (payload.opencodeUiUrl === undefined || typeof payload.opencodeUiUrl === 'string') &&
    (payload.opencodeUiPublicUrl === undefined || typeof payload.opencodeUiPublicUrl === 'string');
}

/** Probes the optional daemon's versioned health seam. Never throws; absence means mock mode. */
export function createDaemonClient(
  config: DaemonConfig | null | undefined,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): DaemonClient {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const rawBase = typeof config?.baseUrl === 'string' ? config.baseUrl.trim() : '';
  const baseUrl = rawBase.replace(/\/+$/, '');
  const endpoint = config?.enabled === true && baseUrl ? `${baseUrl}/health` : '';
  let current = unavailable();
  const snapshot = (): DaemonStatus => ({ ...current, capabilities: [...current.capabilities] });

  return {
    status: snapshot,
    async probe() {
      if (!endpoint) {
        current = unavailable();
        return snapshot();
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await doFetch(endpoint, { signal: controller.signal });
        const payload: unknown = response.ok ? await response.json() : null;
        current = isHealthPayload(payload)
          ? {
              available: true,
              version: payload.version,
              capabilities: payload.capabilities,
              ...(typeof payload.opencodeUiUrl === 'string' && payload.opencodeUiUrl
                ? { opencodeUiUrl: payload.opencodeUiUrl }
                : {}),
              ...(typeof payload.opencodeUiPublicUrl === 'string' && payload.opencodeUiPublicUrl
                ? { opencodeUiPublicUrl: payload.opencodeUiPublicUrl }
                : {}),
            }
          : unavailable();
      } catch {
        current = unavailable();
      } finally {
        clearTimeout(timer);
      }
      return snapshot();
    },
  };
}
