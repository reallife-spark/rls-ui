import type { DaemonClient } from './data/daemon.ts';
import type { DaemonConfig } from './types.ts';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  email: string;
  role: 'admin' | 'user';
  status: string;
  workspaceRoot: string;
  mustChangePassword: boolean;
  totpEnabled?: boolean;
}

declare global {
  interface Window {
    __RLS_AUTH_USER__?: AuthUser;
  }
}

interface LoginResponse {
  user: AuthUser;
  csrfToken: string;
}

const CSRF_COOKIE = 'rls_csrf';

function readCookie(name: string): string {
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const value = part.trim();
    if (value.startsWith(prefix)) return decodeURIComponent(value.slice(prefix.length));
  }
  return '';
}

/** Add the double-submit CSRF header to every unsafe request from the app. */
function installCsrfFetch(): void {
  const marker = '__rlsCsrfInstalled' as const;
  const target = window as Window & { [marker]?: boolean };
  if (target[marker]) return;
  target[marker] = true;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init: RequestInit = {}) => {
    // Same-origin requests already send cookies; this also covers a loopback
    // dev page on a different port, where the daemon allows credentials.
    init = { ...init, credentials: init.credentials ?? 'include' };
    const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const csrf = readCookie(CSRF_COOKIE);
      if (csrf) {
        const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.set('X-CSRF-Token', csrf);
        init = { ...init, headers };
      }
    }
    return original(input, init);
  };
}

function baseUrl(config: DaemonConfig | null | undefined): string {
  return typeof config?.baseUrl === 'string' ? config.baseUrl.trim().replace(/\/+$/, '') : '';
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderShell(title: string, subtitle: string): { card: HTMLElement; form: HTMLFormElement; error: HTMLElement } {
  const host = document.getElementById('app');
  if (!host) throw new Error('missing #app host');
  host.replaceChildren();
  const page = element('div', 'min-h-screen w-full flex items-center justify-center bg-gh-bg text-gh-text p-6');
  const card = element('div', 'w-full max-w-sm space-y-4 rounded-lg border border-gh-border bg-gh-panel p-6');
  card.append(element('h1', 'text-lg font-semibold', title));
  card.append(element('p', 'text-sm text-gh-muted', subtitle));
  const form = document.createElement('form');
  form.className = 'space-y-3';
  const error = element('p', 'text-sm text-gh-danger hidden');
  card.append(form, error);
  page.append(card);
  host.append(page);
  return { card, form, error };
}

function field(label: string, type: string, name: string, autocomplete: string): { wrapper: HTMLElement; input: HTMLInputElement } {
  const wrapper = element('label', 'block space-y-1 text-sm');
  wrapper.append(element('span', 'text-gh-muted', label));
  const input = element('input', 'w-full rounded border border-gh-border bg-gh-bg px-3 py-2 text-gh-text outline-none focus:border-gh-accent');
  input.type = type;
  input.name = name;
  input.setAttribute('autocomplete', autocomplete);
  input.required = true;
  wrapper.append(input);
  return { wrapper, input };
}

function submit(form: HTMLFormElement, label: string): HTMLButtonElement {
  const button = element('button', 'w-full rounded bg-gh-accent px-3 py-2 font-medium text-gh-bg disabled:opacity-50', label);
  button.type = 'submit';
  form.append(button);
  return button;
}

async function postJSON(url: string, body: unknown, fetchImpl: typeof fetch): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const csrf = readCookie(CSRF_COOKIE);
  if (csrf) headers['X-CSRF-Token'] = csrf;
  return fetchImpl(url, {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify(body),
  });
}

function showError(node: HTMLElement, message: string): void {
  node.textContent = message;
  node.classList.remove('hidden');
}

function renderChangePassword(base: string, fetchImpl: typeof fetch): void {
  const { form, error } = renderShell('Choose a new password', 'Your temporary password must be replaced before you can use the cockpit.');
  const current = field('Temporary password', 'password', 'current', 'current-password');
  const next = field('New password', 'password', 'new', 'new-password');
  const confirm = field('Confirm new password', 'password', 'confirm', 'new-password');
  form.append(current.wrapper, next.wrapper, confirm.wrapper);
  const button = submit(form, 'Save password');
  form.addEventListener('submit', event => {
    event.preventDefault();
    error.classList.add('hidden');
    if (next.input.value !== confirm.input.value) {
      showError(error, 'The new passwords do not match.');
      return;
    }
    button.disabled = true;
    void postJSON(`${base}/api/auth/password`, {
      currentPassword: current.input.value,
      newPassword: next.input.value,
    }, fetchImpl)
      .then(async response => {
        if (!response.ok) {
          const payload = await response.json().catch(() => ({})) as { error?: string };
          throw new Error(payload.error ?? `Password change failed (${response.status})`);
        }
        window.location.reload();
      })
      .catch(reason => {
        button.disabled = false;
        showError(error, reason instanceof Error ? reason.message : String(reason));
      });
  });
}

function renderLogin(base: string, fetchImpl: typeof fetch): void {
  const { form, error } = renderShell('Sign in to Real-Life Spark', 'Use your local rls-ui account.');
  const username = field('Username', 'text', 'username', 'username');
  const password = field('Password', 'password', 'password', 'current-password');
  form.append(username.wrapper, password.wrapper);
  const button = submit(form, 'Sign in');

  // Added on the second step, when the account has TOTP enabled.
  let code: { wrapper: HTMLElement; input: HTMLInputElement } | null = null;
  const addCodeStep = (): void => {
    if (code) {
      code.input.focus();
      return;
    }
    code = field('One-time code', 'text', 'code', 'one-time-code');
    code.input.inputMode = 'numeric';
    code.input.autocomplete = 'one-time-code';
    form.insertBefore(code.wrapper, button);
    code.input.focus();
    showError(error, 'Enter the 6-digit code from your authenticator app.');
  };

  form.addEventListener('submit', event => {
    event.preventDefault();
    error.classList.add('hidden');
    button.disabled = true;
    const body: Record<string, string> = {
      username: username.input.value.trim(),
      password: password.input.value,
    };
    if (code) body.code = code.input.value.trim();
    void postJSON(`${base}/api/auth/login`, body, fetchImpl)
      .then(async response => {
        if (!response.ok) {
          const payload = await response.json().catch(() => ({})) as { error?: string; code?: string };
          if (payload.code === 'totp_required') {
            addCodeStep();
            button.disabled = false;
            return;
          }
          throw new Error(payload.error ?? `Sign-in failed (${response.status})`);
        }
        const payload = await response.json() as LoginResponse;
        window.__RLS_AUTH_USER__ = payload.user;
        if (payload.user.mustChangePassword) {
          renderChangePassword(base, fetchImpl);
          return;
        }
        window.location.reload();
      })
      .catch(reason => {
        button.disabled = false;
        showError(error, reason instanceof Error ? reason.message : String(reason));
      });
  });
}

/**
 * Probe the daemon; when the auth capability is present, require a session.
 * Returns false after rendering the login/challenge form. A successful login
 * reloads the page, so the normal app boot can assume an authenticated session.
 */
export async function ensureAuthenticated(
  daemon: DaemonClient,
  config: DaemonConfig | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  installCsrfFetch();
  const base = baseUrl(config);
  if (!config?.enabled || !base) return true;
  await daemon.probe();
  const status = daemon.status();
  if (!status.available || !status.capabilities.includes('auth')) return true;
  try {
    const response = await fetchImpl(`${base}/api/auth/me`, { credentials: 'include' });
    if (response.ok) {
      const payload = await response.json() as { user: AuthUser; totpEnabled?: boolean };
      window.__RLS_AUTH_USER__ = { ...payload.user, totpEnabled: payload.totpEnabled ?? false };
      return true;
    }
  } catch {
    // Fall through to the login form; a transient probe failure must not leave
    // the cockpit unauthenticated.
  }
  renderLogin(base, fetchImpl);
  return false;
}
