import { currentConfig } from '../persistence.ts';
import { events } from '../state.ts';
import { getDesktopClient } from './desktop-client.ts';
import { getVisualSeatClient } from './visual-seat-client.ts';
import type { OfficeWriteChannel } from './office-client.ts';

/** API mode is the default for humans and AIs. Literal "show me" switches the
 *  assistant to Visual mode, where `computer-user` drives the sandbox GUI. */
export type AssistantMode = 'api' | 'visual';
export type GuiAction = Record<string, unknown>;

export interface ModeState {
  mode: AssistantMode;
  driver: 'human' | 'ai' | null;
  sandboxId: string | null;
}

let mode: AssistantMode = 'api';
let driver: 'human' | 'ai' | null = null;
let sandboxId: string | null = null;

export const visualMode = (): ModeState => ({ mode, driver, sandboxId: sandboxId ?? null });

export function setMode(next: AssistantMode, reason = 'manual'): void {
  if (next === mode) return;
  mode = next;
  if (next === 'api') driver = null;
  events.emit('desktop:input-mode', { mode, driver, sandboxId, reason });
}

/** Configurable phrase; offline-safe because it reads the checked-in config. */
export function isShowMe(text: string): boolean {
  const phrase = currentConfig().collaboration?.ui?.showMePhrase || 'show me';
  const needle = phrase.trim().toLowerCase();
  return needle.length > 0 && text.toLowerCase().includes(needle);
}

/** Channel used for attribution: Visual mode writes are `visual`, else `api`. */
export function currentChannel(): OfficeWriteChannel {
  return mode === 'visual' ? 'visual' : 'api';
}

/** Point the daemon-managed headless Collabora seat at the same document the
 *  humans see. This is the AI's eyes and hands for a "show me" document edit. */
export async function attachVisualDocument(url: string): Promise<boolean> {
  if (mode !== 'visual') return false;
  const ok = await getVisualSeatClient().attach(url);
  if (ok) {
    driver = 'ai';
    events.emit('desktop:input-mode', { mode, driver, sandboxId, reason: 'ai-visual-document' });
  }
  return ok;
}

/** Send one attributed GUI action through the `computer-user` screen seam:
 *  the headless Collabora seat for a document, the Desktop sandbox otherwise. */
export async function driveGui(
  action: GuiAction,
  id = sandboxId,
  target: 'sandbox' | 'document' = 'sandbox',
): Promise<boolean> {
  if (mode !== 'visual') return false;
  if (target === 'document') {
    const ok = await getVisualSeatClient().input(action);
    if (ok) {
      driver = 'ai';
      events.emit('desktop:input-mode', { mode, driver, sandboxId, reason: 'ai-drive-document' });
    }
    return ok;
  }
  if (!id) return false;
  const result = await getDesktopClient().input(id, action, 'ai');
  if (result.ok) {
    driver = 'ai';
    sandboxId = id;
    events.emit('desktop:input-mode', { mode, driver, sandboxId, reason: 'ai-drive' });
  }
  return result.ok;
}

/** Hand driving back to the AI after a human takeover. */
export async function releaseDriver(id = sandboxId): Promise<boolean> {
  if (!id) return false;
  const result = await getDesktopClient().input(id, { type: 'release' }, 'human');
  if (result.ok) {
    driver = null;
    events.emit('desktop:input-mode', { mode, driver, sandboxId: id, reason: 'human-release' });
  }
  return result.ok;
}

/** Human input wins: release the AI driver before the human takes control. */
export async function humanTakeover(id: string): Promise<boolean> {
  sandboxId = id;
  driver = null;
  events.emit('desktop:input-mode', { mode, driver, sandboxId, reason: 'human-takeover' });
  const result = await getDesktopClient().input(id, { type: 'takeover' }, 'human');
  return result.ok;
}
