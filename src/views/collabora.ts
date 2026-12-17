import { officeMarkup } from './markup.ts';
import {
  fetchDiscoveryActions, fetchManifestEntries, resolveFileEditorUrl, type OfficeDocument,
} from '../data/office.ts';
import { getCollaborationClient } from '../data/collaboration-client.ts';
import { escapeHtml, events } from '../state.ts';
import { currentConfig } from '../persistence.ts';
import { getOfficeClient } from '../data/office-client.ts';
import { createUserDocument, fetchUserDocuments, fetchUserOfficeToken, isUserSurface } from '../data/office-user.ts';
import {
  documentsForType, isDraftOfficeFile, supportedOfficeTypes, templatesForTypes, type OfficeDocType,
} from '../data/office-templates.ts';
import type { OfficeConfig, ViewContext } from '../types.ts';

/** The human seat token scopes Collabora's identity for this browser. When the
 *  collaboration capability is offline, the legacy token is kept. */
async function humanToken(document: string): Promise<string | undefined> {
  const client = getCollaborationClient();
  if (!client.status().available) return undefined;
  const seats = await client.seats(document);
  events.emit('collab:seats', { document, seats });
  const human = seats.find(seat => seat.kind === 'human');
  return human?.token;
}

function setStatus(element: HTMLElement, message: string, isError = false): void {
  const status = element.querySelector<HTMLElement>('#office-status');
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('text-gh-coral', isError);
  status.classList.toggle('text-gh-muted', !isError);
}

// The WOPI host indexes the whole vault; the Desktop surface lists executable
// documents first, then plain text, and hides binaries Collabora cannot open.
const NATIVE_OFFICE = /\.(docx?|odt|ods|odp|xlsx?|pptx?|rtf)$/i;
const TEXT_OFFICE = /\.(md|txt)$/i;

function officeDocuments(entries: OfficeDocument[]): OfficeDocument[] {
  const native = entries.filter(entry => NATIVE_OFFICE.test(entry.label));
  if (native.length > 0) return native;
  const text = entries.filter(entry => TEXT_OFFICE.test(entry.label));
  return text.length > 0 ? text.slice(0, 200) : entries;
}

function populateSelector(root: HTMLElement, entries: OfficeDocument[], preferred: string): string {
  const visible = officeDocuments(entries);
  const selector = root.querySelector<HTMLSelectElement>('#office-doc-selector');
  if (!selector) return preferred;
  selector.replaceChildren();
  visible.forEach(entry => {
    const option = document.createElement('option');
    option.value = entry.id;
    option.textContent = entry.label;
    selector.appendChild(option);
  });
  const match = visible.find(entry => entry.label === preferred || entry.id === preferred);
  selector.value = match?.id ?? (visible[0]?.id ?? preferred);
  return selector.value;
}

function showLanding(root: HTMLElement, visible: boolean): void {
  root.dataset.officeMode = visible ? 'landing' : 'editor';
  root.querySelector<HTMLElement>('#collabora-landing')?.classList.toggle('hidden', !visible);
}

function renderLanding(root: HTMLElement, entries: OfficeDocument[], actions: Map<string, string>): void {
  const body = root.querySelector<HTMLElement>('#collabora-landing-body');
  if (!body) return;
  const templates = templatesForTypes(supportedOfficeTypes(actions));
  const documents = officeDocuments(entries);
  body.innerHTML =
    '<div><div class="text-[10px] uppercase tracking-wider text-gh-muted mb-1">Templates</div>' +
    '<div class="grid grid-cols-2 xl:grid-cols-3 gap-2">' +
    templates.map(template =>
      `<button type="button" data-office-template="${template.ext}" class="text-left p-2 rounded border border-gh-border bg-gh-panel hover:border-gh-accent">` +
      `<div class="text-[11px] text-gh-text font-semibold">${escapeHtml(template.label)}</div>` +
      `<div class="text-[9px] text-gh-accent font-mono">.${template.ext}</div>` +
      `<div class="text-[9px] text-gh-muted">${escapeHtml(template.description)}</div></button>`).join('') +
    '</div></div>' +
    '<div><div class="text-[10px] uppercase tracking-wider text-gh-muted mb-1">Available documents</div>' +
    '<div class="space-y-1.5">' +
    (documents.length
      ? documents.map(document =>
        `<button type="button" data-office-open="${escapeHtml(document.id)}" class="w-full text-left flex items-center gap-2 p-2 rounded border border-gh-border bg-gh-panel hover:border-gh-accent">` +
        `<div class="min-w-0 flex-1"><div class="truncate text-[11px] text-gh-text">${escapeHtml(document.label)}</div>` +
        `<div class="truncate text-[9px] text-gh-muted font-mono">${escapeHtml(document.id)}</div></div>` +
        `${isDraftOfficeFile(document) ? '<span class="text-[9px] text-gh-amber border border-gh-amber/40 rounded px-1">Draft</span>' : ''}</button>`).join('')
      : '<div class="text-[10px] text-gh-muted">No documents found in the manifest.</div>') +
    '</div></div>';
}

async function mountDocument(root: HTMLElement, office: OfficeConfig, file: OfficeDocument): Promise<void> {
  try {
    const user = isUserSurface();
    const token = user ? await fetchUserOfficeToken(file.id) : await humanToken(file.id);
    // Users fetch discovery through the public /ui/office path; the scoped
    // WOPISrc still points at the daemon-side WOPI host.
    const editorOffice = user ? { ...office, wopiBaseUrl: './office' } : office;
    const url = await resolveFileEditorUrl(editorOffice, file.id, token ?? undefined);
    if (!url) {
      setStatus(root, 'Collabora not configured — set Desktop URLs in Settings');
      showLanding(root, true);
      return;
    }
    root.dataset.editorUrl = url;
    const existing = root.querySelector<HTMLElement>('#office-editor-frame');
    let frame: HTMLIFrameElement;
    if (existing?.tagName === 'IFRAME') {
      frame = existing as HTMLIFrameElement;
      frame.src = url;
    } else {
      frame = document.createElement('iframe');
      frame.id = 'office-editor-frame';
      frame.title = 'Collabora Editor';
      frame.className = 'w-full h-full border-0 bg-white';
      frame.allow = 'clipboard-read; clipboard-write; fullscreen';
      frame.src = url;
      if (existing) existing.replaceWith(frame);
      else root.querySelector('#office-screen-area')?.appendChild(frame);
    }
    showLanding(root, false);
    setStatus(root, `Editing ${file.label} · Collabora CODE (arm64)`);
  } catch (error) {
    setStatus(root, `Collabora error: ${error instanceof Error ? error.message : String(error)}`, true);
    showLanding(root, true);
  }
}

let refreshSubscribed = false;
let activeOfficeRoot: HTMLElement | null = null;

async function refresh(root: HTMLElement, preferred?: string): Promise<void> {
  const office = currentConfig().office;
  const user = isUserSurface();
  const [entries, actions] = await Promise.all([
    user ? fetchUserDocuments() : fetchManifestEntries(office.manifestUrl),
    user ? Promise.resolve(new Map<string, string>()) : fetchDiscoveryActions(office).catch(() => new Map<string, string>()),
  ]);
  const selected = populateSelector(root, entries, preferred || office.document);
  renderLanding(root, entries, actions);
  if (root.dataset.officeMode === 'landing' && !preferred) return;
  const id = preferred && entries.some(entry => entry.id === preferred) ? preferred : selected;
  const label = entries.find(entry => entry.id === id)?.label ?? id;
  await mountDocument(root, office, { id, label });
}

/** Registered as `collabora`: the Desktop workspace's Collabora landing + editor. */
export function createCollabora(ctx: ViewContext, _state?: Record<string, unknown>): HTMLElement {
  const element = document.createElement('section');
  element.id = 'view-office-workspace';
  element.dataset.view = 'collabora';
  element.innerHTML = officeMarkup;
  activeOfficeRoot = element;

  const office = ctx.config.office;
  element.querySelector<HTMLButtonElement>('#office-open-tab')!.addEventListener('click', () => {
    const url = element.dataset.editorUrl;
    if (url) window.open(url, '_blank', 'noopener');
  });
  element.querySelector<HTMLSelectElement>('#office-doc-selector')!.addEventListener('change', event => {
    const selector = event.target as HTMLSelectElement;
    const id = selector.value;
    const label = selector.selectedOptions[0]?.textContent || id;
    void mountDocument(element, currentConfig().office, { id, label });
  });
  element.querySelector<HTMLElement>('#office-browse')?.addEventListener('click', () => {
    showLanding(element, true);
    void refresh(element).catch(error =>
      setStatus(element, `Collabora error: ${error instanceof Error ? error.message : String(error)}`, true));
  });
  element.querySelector<HTMLElement>('#collabora-landing-body')?.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    const open = target.closest<HTMLElement>('[data-office-open]');
    if (open) {
      const id = open.dataset.officeOpen!;
      const label = open.querySelector<HTMLElement>('.text-gh-text')?.textContent || id;
      void mountDocument(element, currentConfig().office, { id, label });
      return;
    }
    const template = target.closest<HTMLElement>('[data-office-template]');
    if (!template) return;
    const ext = template.dataset.officeTemplate as OfficeDocType;
    void fetchManifestEntries(currentConfig().office.manifestUrl).then(entries => {
      const match = documentsForType(officeDocuments(entries), ext)[0];
      if (match) {
        void mountDocument(element, currentConfig().office, match);
        return;
      }
      setStatus(element, `No .${ext} file available yet — ask AI to draft one, then review it here.`, true);
      showLanding(element, true);
    }).catch(error =>
      setStatus(element, `Collabora error: ${error instanceof Error ? error.message : String(error)}`, true));
  });

  const newButton = element.querySelector<HTMLButtonElement>('#office-new');
  const newName = element.querySelector<HTMLInputElement>('#office-new-name');
  // The daemon bridge writes .docx only; anything else must come from the office host.
  if (newButton) {
    newButton.disabled = isUserSurface() ? false : !getOfficeClient().status().available;
    newButton.classList.remove('hidden');
  }
  newName?.classList.remove('hidden');
  newButton?.addEventListener('click', () => {
    const raw = (newName?.value || '').trim();
    const name = raw || `report-${new Date().toISOString().slice(0, 10)}.docx`;
    if (!/\.docx$/i.test(name)) {
      setStatus(element, 'The office bridge creates .docx documents; add the extension', true);
      return;
    }
    setStatus(element, `Creating ${name}…`);
    if (isUserSurface()) {
      void createUserDocument(name).then(doc => {
        if (!doc) {
          setStatus(element, 'Create failed — check the name and your session', true);
          return;
        }
        if (newName) newName.value = '';
        setStatus(element, `Created ${doc.label}`);
        void refresh(element, doc.id);
      });
      return;
    }
    void getOfficeClient().write('create', name, `# ${name.replace(/\.docx$/i, '')}\n\n`).then(result => {
      if (!result.ok) {
        setStatus(element, `Create failed: ${result.error || 'unknown error'}`, true);
        return;
      }
      if (newName) newName.value = '';
      setStatus(element, `Created ${name}`);
      document.dispatchEvent(new CustomEvent('office:refresh', { detail: { name, action: 'create' } }));
    });
  });

  if (!refreshSubscribed) {
    refreshSubscribed = true;
    // F09: an assistant write refreshes the document index and the open editor.
    document.addEventListener('office:refresh', event => {
      const root = activeOfficeRoot;
      if (!root?.isConnected) return;
      const detail = (event as CustomEvent<{ name?: string; action?: string }>).detail;
      void refresh(root, detail?.name).catch(error =>
        setStatus(root, `Collabora refresh failed: ${error instanceof Error ? error.message : String(error)}`, true));
    });
  }

  if (!office.editorBaseUrl || !office.wopiBaseUrl) {
    setStatus(element, 'Collabora not configured — set Desktop URLs in Settings');
    showLanding(element, true);
    return element;
  }

  void (async () => {
    try {
      const user = isUserSurface();
      const entries = user ? await fetchUserDocuments() : await fetchManifestEntries(office.manifestUrl);
      const actions = user ? new Map<string, string>() : await fetchDiscoveryActions(office).catch(() => new Map<string, string>());
      const selected = populateSelector(element, entries, office.document);
      renderLanding(element, entries, actions);
      if (entries.length === 0) {
        setStatus(element, 'Document index is empty — run seed-docs.py on agx64');
        showLanding(element, true);
        return;
      }
      const label = entries.find(entry => entry.id === selected)?.label ?? selected;
      await mountDocument(element, office, { id: selected, label });
    } catch (error) {
      setStatus(element, `Collabora error: ${error instanceof Error ? error.message : String(error)}`, true);
      showLanding(element, true);
    }
  })();

  return element;
}
