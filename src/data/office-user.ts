import { getDaemonRuntime } from './daemon-runtime.ts';
import type { OfficeDocument } from './office.ts';

function base(): string {
  return getDaemonRuntime().baseUrl.replace(/\/+$/, '');
}

export async function fetchUserDocuments(): Promise<OfficeDocument[]> {
  const root = base();
  if (!root) return [];
  try {
    const response = await fetch(`${root}/api/office/documents`, { credentials: 'include' });
    if (!response.ok) return [];
    const payload = await response.json() as { documents?: Array<{ id?: unknown; label?: unknown }> };
    return (payload.documents ?? [])
      .filter((doc): doc is { id: string; label: string } => typeof doc.id === 'string' && typeof doc.label === 'string')
      .map(doc => ({ id: doc.id, label: doc.label }));
  } catch {
    return [];
  }
}

export async function fetchUserOfficeToken(document: string): Promise<string | null> {
  const root = base();
  if (!root) return null;
  try {
    const response = await fetch(`${root}/api/office/token?document=${encodeURIComponent(document)}`, { credentials: 'include' });
    if (!response.ok) return null;
    const payload = await response.json() as { token?: unknown };
    return typeof payload.token === 'string' ? payload.token : null;
  } catch {
    return null;
  }
}

export async function createUserDocument(name: string): Promise<OfficeDocument | null> {
  const root = base();
  if (!root) return null;
  try {
    const response = await fetch(`${root}/api/office/user-create`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) return null;
    const payload = await response.json() as { document?: { id?: unknown; label?: unknown } };
    const doc = payload.document;
    return doc && typeof doc.id === 'string' && typeof doc.label === 'string' ? { id: doc.id, label: doc.label } : null;
  } catch {
    return null;
  }
}

export function isUserSurface(): boolean {
  return document.documentElement.dataset.role === 'user';
}
