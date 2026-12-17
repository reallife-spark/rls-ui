export const GITEA_URL = 'https://real-life.dev/gitea/';

/** Gitea's own login screen; the Forge prompt links here rather than to a
 *  hard-coded dashboard route that does not exist in this deployment. */
export function giteaSignInUrl(): string {
  return `${GITEA_URL}user/login`;
}

export type GiteaTarget =
  | { kind: 'frame'; url: string }
  | { kind: 'fallback'; url: string };

function isRemovedDashboard(url: URL): boolean {
  return url.pathname === '/gitea/dashboard' || url.pathname === '/gitea/dashboard/';
}

/** Gitea sends X-Frame-Options: SAMEORIGIN, so only same-origin pages may frame it. */
export function resolveGiteaTarget(rawUrl: string | undefined, origin: string): GiteaTarget {
  try {
    const resolved = new URL(rawUrl ?? giteaSignInUrl(), origin);
    // A stale bookmark or config value must not strand the operator on a 404.
    if (isRemovedDashboard(resolved)) return { kind: 'frame', url: giteaSignInUrl() };
    if (resolved.origin === origin) return { kind: 'frame', url: resolved.href };
  } catch {
    // Fall through to the explicit fallback below.
  }
  return { kind: 'fallback', url: GITEA_URL };
}
