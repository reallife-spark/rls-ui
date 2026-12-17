import assert from 'node:assert/strict';
import test from 'node:test';

import { currentChannel, humanTakeover, isShowMe, setMode, visualMode, driveGui, attachVisualDocument, releaseDriver } from '../src/data/visual-mode.ts';
import { setDesktopClient } from '../src/data/desktop-client.ts';
import { setVisualSeatClient } from '../src/data/visual-seat-client.ts';
import { events } from '../src/state.ts';
import { setCollaborationOverride } from '../src/persistence.ts';

function stubLocalStorage() {
  const store = new Map<string, string>();
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    },
  });
  return { restore: () => Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: original }) };
}

const stubDesktop = (calls: Array<{ id: string; driver: string; action: unknown }>) => ({
  status: () => ({ available: true }),
  async sandboxes() { return []; },
  async connect() { return null; },
  async driver() { return null; },
  async input(id: string, action: Record<string, unknown>, driver: 'human' | 'ai') {
    calls.push({ id, driver, action });
    return { ok: true, driver };
  },
  async snapshot() { return true; },
  async restore() { return true; },
  async detach() { return true; },
});

test('API mode is the default and unknown phrases do not switch it', () => {
  const storage = stubLocalStorage();
  try {
    setMode('api');
    assert.equal(currentChannel(), 'api');
    assert.equal(visualMode().mode, 'api');
    assert.equal(isShowMe('please edit the document'), false);
    assert.equal(isShowMe(''), false);
  } finally {
    storage.restore();
  }
});

test('show me phrase is detected case-insensitively and is configurable', () => {
  const storage = stubLocalStorage();
  try {
    setCollaborationOverride({ ui: { activityLimit: 50, aiLabel: 'OpenCode', showMePhrase: 'take the wheel' } });
    assert.equal(isShowMe('Can you TAKE THE WHEEL and click save?'), true);
    assert.equal(isShowMe('show me the graph'), false);
    setCollaborationOverride({ ui: { activityLimit: 50, aiLabel: 'OpenCode', showMePhrase: 'show me' } });
    assert.equal(isShowMe('SHOW ME how'), true);
  } finally {
    storage.restore();
  }
});

test('visual mode sets the visual channel and drives attributed GUI input', async () => {
  const calls: Array<{ id: string; driver: string; action: unknown }> = [];
  setDesktopClient(stubDesktop(calls));
  const seen: unknown[] = [];
  const off = events.on('desktop:input-mode', payload => seen.push(payload));
  try {
    setMode('visual', 'show-me');
    assert.equal(currentChannel(), 'visual');
    assert.equal(await driveGui({ type: 'key', key: 'Enter' }, 'desk-1'), true);
    assert.deepEqual(calls, [{ id: 'desk-1', driver: 'ai', action: { type: 'key', key: 'Enter' } }]);
    assert.equal(visualMode().driver, 'ai');
    assert.ok(seen.length >= 2);
  } finally {
    off();
    setMode('api');
  }
});

test('human takeover releases the AI driver before taking control', async () => {
  const calls: Array<{ id: string; driver: string; action: unknown }> = [];
  setDesktopClient(stubDesktop(calls));
  try {
    setMode('visual');
    await driveGui({ type: 'click', x: 10, y: 20 }, 'desk-1');
    assert.equal(await humanTakeover('desk-1'), true);
    assert.equal(visualMode().driver, null);
    assert.equal(calls.at(-1)?.driver, 'human');
    assert.equal((calls.at(-1)?.action as { type: string }).type, 'takeover');
  } finally {
    setMode('api');
  }
});

const stubVisualSeat = () => {
  const calls: Array<{ action: string; value: unknown }> = [];
  return {
    calls,
    client: {
      status: () => ({ available: true }),
      async state() { return { available: true, attached: true, url: 'http://127.0.0.1:8080/doc' }; },
      async attach(url: string) { calls.push({ action: 'attach', value: url }); return true; },
      async frame() { return new Uint8Array(); },
      async input(event: Record<string, unknown>) { calls.push({ action: 'input', value: event }); return true; },
      async detach() { calls.push({ action: 'detach', value: null }); return true; },
    },
  };
};

test('show me attaches the headless Collabora seat and drives document input there', async () => {
  const desktopCalls: Array<{ id: string; driver: string; action: unknown }> = [];
  setDesktopClient(stubDesktop(desktopCalls));
  const seat = stubVisualSeat();
  setVisualSeatClient(seat.client as never);
  try {
    setMode('visual', 'show-me');
    assert.equal(await attachVisualDocument('http://127.0.0.1:8080/doc'), true);
    assert.equal(await driveGui({ type: 'mousePressed', x: 7, y: 9 }, 'doc.docx', 'document'), true);
    assert.deepEqual(seat.calls.map(call => call.action), ['attach', 'input']);
    assert.deepEqual(seat.calls[1].value, { type: 'mousePressed', x: 7, y: 9 });
    assert.equal(desktopCalls.length, 0, 'document input must not go to the desktop sandbox');
    assert.equal(visualMode().driver, 'ai');
  } finally {
    setMode('api');
  }
});

test('releaseDriver hands control back with an attributable human release', async () => {
  const calls: Array<{ id: string; driver: string; action: unknown }> = [];
  setDesktopClient(stubDesktop(calls));
  try {
    setMode('visual');
    await driveGui({ type: 'key', key: 'a' }, 'desk-1');
    assert.equal(await releaseDriver('desk-1'), true);
    assert.equal(calls.at(-1)?.driver, 'human');
    assert.deepEqual(calls.at(-1)?.action, { type: 'release' });
    assert.equal(visualMode().driver, null);
  } finally {
    setMode('api');
  }
});

test('driveGui is a no-op outside visual mode', async () => {
  const calls: Array<{ id: string; driver: string; action: unknown }> = [];
  setDesktopClient(stubDesktop(calls));
  setMode('api');
  assert.equal(await driveGui({ type: 'key', key: 'a' }, 'desk-1'), false);
  assert.equal(calls.length, 0);
});
