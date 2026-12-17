import type { AuthUser } from './auth.ts';

interface AdminService {
  service: string;
  externalId?: string;
  status: string;
  permission: string;
  detail?: string;
  updatedAt?: string;
}

interface AdminUser extends AuthUser {
  createdAt: string;
  lastLoginAt: string;
  services?: AdminService[];
}

const SERVICE_ORDER = ['ui', 'host', 'gitea', 'opencode', 'office', 'vm', 'files', 'terminal'];

/** The permissions each service understands, and what `none`/`off` means. */
const PERMISSIONS: Record<string, string[]> = {
  ui: ['none', 'write', 'admin'],
  host: [],
  gitea: ['none', 'read', 'write', 'admin'],
  opencode: ['none', 'own'],
  office: ['none', 'own'],
  vm: ['off', 'on'],
  files: ['none', 'own'],
  terminal: ['none', 'own', 'host'],
};

const STATUS_CLASS: Record<string, string> = {
  ready: 'border-gh-green/50 bg-gh-green/10 text-gh-green',
  'on-demand': 'border-gh-border bg-gh-bg text-gh-muted',
  degraded: 'border-gh-coral/50 bg-gh-coral/10 text-gh-coral',
  disabled: 'border-gh-border bg-gh-bg text-gh-muted/60 line-through',
};

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function input(placeholder: string, type = 'text'): HTMLInputElement {
  const field = node('input', 'w-full rounded border border-gh-border bg-gh-bg px-2 py-1.5 text-sm text-gh-text outline-none focus:border-gh-accent');
  field.type = type;
  field.placeholder = placeholder;
  return field;
}

async function api(base: string, path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(`${base}${path}`, { credentials: 'include', ...init });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(payload.error ?? `request failed (${response.status})`));
  return payload;
}

function serviceLabel(service: AdminService): string {
  return service.status === 'on-demand' ? `${service.service} ·` : `${service.service} ${service.status}`;
}

export function mountAdminPanel(base: string, actor: AuthUser): void {
  if (actor.role !== 'admin' || document.getElementById('rls-admin-toggle')) return;
  const root = document.getElementById('app');
  if (!root) return;

  const toggle = node('button', 'fixed bottom-3 right-3 z-40 rounded border border-gh-border bg-gh-panel px-3 py-1.5 text-xs font-medium text-gh-text shadow', 'Admin');
  toggle.id = 'rls-admin-toggle';
  toggle.type = 'button';

  const overlay = node('div', 'fixed inset-0 z-50 hidden items-center justify-center bg-black/60 p-4');
  const panel = node('div', 'flex max-h-[88vh] w-full max-w-5xl flex-col gap-3 overflow-hidden rounded-lg border border-gh-border bg-gh-panel p-4 text-sm text-gh-text shadow-xl');
  const header = node('div', 'flex items-center justify-between gap-3');
  header.append(node('h2', 'text-base font-semibold', 'Users and permissions'));
  const close = node('button', 'rounded border border-gh-border px-2 py-1 text-xs', 'Close');
  close.type = 'button';
  header.append(close);
  const status = node('p', 'text-xs text-gh-muted');
  const view = node('div', 'flex min-h-0 flex-1 flex-col gap-3 overflow-auto');

  panel.append(header, status, view);
  overlay.append(panel);
  document.body.append(toggle, overlay);

  const show = (): void => {
    overlay.classList.remove('hidden');
    overlay.classList.add('flex');
    void showUsers();
  };
  const hide = (): void => {
    overlay.classList.add('hidden');
    overlay.classList.remove('flex');
  };
  toggle.addEventListener('click', show);
  close.addEventListener('click', hide);
  overlay.addEventListener('click', event => {
    if (event.target === overlay) hide();
  });

  const showCredentials = (payload: Record<string, unknown>): void => {
    const lines: string[] = [];
    if (typeof payload.temporaryPassword === 'string') lines.push(`Password: ${payload.temporaryPassword}`);
    if (typeof payload.sshPrivateKey === 'string') lines.push(`SSH key (save as a 0600 file):\n${payload.sshPrivateKey.trim()}`);
    if (typeof payload.sshCommand === 'string') lines.push(`SSH: ${payload.sshCommand}`);
    if (Array.isArray(payload.warnings) && payload.warnings.length) lines.push(`Needs attention:\n${payload.warnings.map(String).join('\n')}`);
    if (!lines.length) return;
    status.textContent = `One-time credentials for ${payload.user ? String((payload.user as AuthUser).username) : 'the user'}: ${lines.join(' | ')}`;
  };

  const permissionButton = (user: AdminUser, service: AdminService, value: string): HTMLButtonElement => {
    const active = service.permission === value;
    const button = node(
      'button',
      `rounded border px-2 py-0.5 text-[10px] ${active ? 'border-gh-accent bg-gh-accent/15 text-gh-accent font-semibold' : 'border-gh-border text-gh-muted hover:text-gh-text'}`,
      value,
    );
    button.type = 'button';
    button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', () => {
      if (active) return;
      status.textContent = `Setting ${service.service} → ${value}…`;
      void api(base, `/api/admin/users/${encodeURIComponent(user.id)}/services/${encodeURIComponent(service.service)}/permission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permission: value }),
      })
        .then(() => { status.textContent = `${service.service} → ${value}`; void showEditor(user.id); })
        .catch(reason => { status.textContent = reason instanceof Error ? reason.message : String(reason); });
    });
    return button;
  };

  /** Per-user editor: account actions plus one row per service and its level. */
  const showEditor = async (userId: string): Promise<void> => {
    status.textContent = 'Loading…';
    view.replaceChildren();
    let user: AdminUser | undefined;
    try {
      const payload = await api(base, '/api/admin/users') as { users: AdminUser[] };
      user = payload.users.find(item => item.id === userId);
    } catch (reason) {
      status.textContent = reason instanceof Error ? reason.message : String(reason);
      return;
    }
    if (!user) {
      status.textContent = 'User not found';
      void showUsers();
      return;
    }
    const services = (user.services ?? []).slice().sort(
      (a, b) => SERVICE_ORDER.indexOf(a.service) - SERVICE_ORDER.indexOf(b.service));

    const head = node('div', 'flex items-start justify-between gap-3 rounded border border-gh-border bg-gh-bg p-3');
    const names = node('div', '');
    names.append(
      node('div', 'text-sm font-semibold', user.displayName),
      node('div', 'text-[11px] text-gh-muted', `${user.username} · ${user.role} · ${user.status}${user.lastLoginAt ? ` · last login ${user.lastLoginAt}` : ''}`),
    );
    const back = node('button', 'rounded border border-gh-border px-2 py-1 text-[11px]', 'Back to users');
    back.type = 'button';
    back.addEventListener('click', () => { void showUsers(); });
    head.append(names, back);
    view.append(head);

    const actions = node('div', 'flex flex-wrap items-center gap-2');
    const accountAction = (label: string, path: string): HTMLButtonElement => {
      const button = node('button', 'rounded border border-gh-border px-2 py-1 text-[11px]', label);
      button.type = 'button';
      button.addEventListener('click', () => {
        void api(base, `/api/admin/users/${encodeURIComponent(user!.id)}/${path}`, { method: 'POST' })
          .then(payload => { showCredentials(payload as Record<string, unknown>); void showEditor(user!.id); })
          .catch(reason => { status.textContent = reason instanceof Error ? reason.message : String(reason); });
      });
      return button;
    };
    actions.append(
      accountAction(user.status === 'disabled' ? 'Enable account' : 'Disable account', user.status === 'disabled' ? 'enable' : 'disable'),
      accountAction('Reset password', 'reset-password'),
      node('span', 'text-[10px] text-gh-muted', 'A level of none/off removes that service for this user.'),
    );
    view.append(actions);

    const list = node('div', 'flex flex-col gap-2');
    for (const service of services) {
      const row = node('div', 'flex flex-wrap items-center justify-between gap-2 rounded border border-gh-border bg-gh-bg p-2');
      const left = node('div', 'min-w-[220px] flex-1');
      const title = node('div', 'flex items-center gap-2');
      title.append(
        node('span', 'text-[12px] font-medium', service.service),
        node('span', `rounded border px-1 py-0.5 text-[9px] ${STATUS_CLASS[service.status] ?? STATUS_CLASS['on-demand']}`, service.status),
      );
      left.append(title);
      if (service.detail) left.append(node('p', 'text-[10px] text-gh-muted', service.detail));

      const right = node('div', 'flex flex-wrap items-center gap-1');
      const options = PERMISSIONS[service.service] ?? [];
      for (const option of options) right.append(permissionButton(user, service, option));
      if (options.length === 0) right.append(node('span', 'text-[10px] text-gh-muted', 'provisioned at creation'));

      if (service.status === 'degraded' || service.status === 'disabled') {
        const retry = node('button', 'rounded border border-gh-coral/50 px-2 py-0.5 text-[10px] text-gh-coral', 'Retry');
        retry.type = 'button';
        retry.addEventListener('click', () => {
          status.textContent = `Retrying ${service.service}…`;
          void api(base, `/api/admin/users/${encodeURIComponent(user!.id)}/services/${encodeURIComponent(service.service)}/retry`, { method: 'POST' })
            .then(() => { status.textContent = `${service.service} retried`; void showEditor(user!.id); })
            .catch(reason => { status.textContent = reason instanceof Error ? reason.message : String(reason); });
        });
        right.append(retry);
      }
      row.append(left, right);
      list.append(row);
    }
    view.append(list);
    status.textContent = `${user.displayName}: choose a level per service`;
  };

  const showUsers = async (): Promise<void> => {
    status.textContent = 'Loading…';
    view.replaceChildren();

    const addForm = node('form', 'grid gap-2 rounded border border-gh-border p-3 md:grid-cols-4');
    const username = input('username');
    const displayName = input('display name');
    const email = input('email');
    const add = node('button', 'rounded bg-gh-accent px-3 py-1.5 text-xs font-medium text-gh-bg', 'Add user');
    add.type = 'submit';
    addForm.append(username, displayName, email, add);

    const tableWrap = node('div', 'overflow-auto rounded border border-gh-border');
    const table = node('table', 'w-full border-collapse text-left text-xs');
    const head = node('thead', 'bg-gh-bg text-gh-muted');
    const headRow = node('tr', '');
    for (const label of ['User', 'Role', 'Services', 'Actions']) headRow.append(node('th', 'px-2 py-1.5 font-medium', label));
    head.append(headRow);
    const body = node('tbody', '');
    table.append(head, body);
    tableWrap.append(table);
    view.append(addForm, tableWrap);

    addForm.addEventListener('submit', event => {
      event.preventDefault();
      add.disabled = true;
      status.textContent = 'Creating user and services…';
      void api(base, '/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.value.trim(),
          displayName: displayName.value.trim(),
          email: email.value.trim(),
        }),
      })
        .then(payload => { addForm.reset(); showCredentials(payload as Record<string, unknown>); void showUsers(); })
        .catch(reason => { status.textContent = reason instanceof Error ? reason.message : String(reason); })
        .finally(() => { add.disabled = false; });
    });

    try {
      const payload = await api(base, '/api/admin/users') as { users: AdminUser[] };
      body.replaceChildren();
      for (const user of payload.users) {
        const row = node('tr', 'border-t border-gh-border align-top');
        const nameCell = node('td', 'px-2 py-1.5');
        const manage = node('button', 'text-left font-medium hover:text-gh-accent', user.displayName);
        manage.type = 'button';
        manage.addEventListener('click', () => { void showEditor(user.id); });
        nameCell.append(manage, node('div', 'text-gh-muted', user.username));
        row.append(nameCell, node('td', 'px-2 py-1.5', user.role));

        const chips = node('td', 'px-2 py-1.5');
        const services = (user.services ?? []).slice().sort(
          (a, b) => SERVICE_ORDER.indexOf(a.service) - SERVICE_ORDER.indexOf(b.service));
        for (const service of services) {
          const chip = node('span', `mr-1 mb-1 inline-block rounded border px-1 py-0.5 text-[9px] ${STATUS_CLASS[service.status] ?? STATUS_CLASS['on-demand']}`);
          chip.textContent = serviceLabel(service);
          chip.title = `${service.detail || service.status} · ${service.permission}`;
          chips.append(chip);
        }
        row.append(chips);

        const actionsCell = node('td', 'px-2 py-1.5');
        const open = node('button', 'rounded border border-gh-border px-1.5 py-0.5 text-[10px]', 'Manage permissions');
        open.type = 'button';
        open.addEventListener('click', () => { void showEditor(user.id); });
        actionsCell.append(open);
        row.append(actionsCell);
        body.append(row);
      }
      const degraded = payload.users.reduce(
        (total, user) => total + (user.services ?? []).filter(item => item.status === 'degraded').length, 0);
      status.textContent = `${payload.users.length} user(s)` + (degraded ? `, ${degraded} service(s) need attention` : '');
    } catch (reason) {
      status.textContent = reason instanceof Error ? reason.message : String(reason);
    }
  };
}
