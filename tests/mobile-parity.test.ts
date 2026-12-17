import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CONVERSATION_LISTEN, CONVERSATION_SILENCE, PREFERENCES_DEFAULTS, displaySwitchModeLabel,
  normalizePreferences,
} from '../src/data/preferences.ts';
import {
  addConnection, activateConnection, activeConnection, normalizeConnections, removeConnection,
  updateConnection, validateConnection,
} from '../src/data/connections.ts';
import {
  DEFAULT_MODEL_ID, LOCAL_MODELS, createLocalAiClient, formatBytes, modelById, normalizeLocalAi,
} from '../src/data/local-ai.ts';
import {
  notificationPermission, notificationsSupported, notify, shouldNotify,
} from '../src/data/desktop-notifications.ts';

test('preferences normalize mobile ranges and defaults', () => {
  assert.equal(normalizePreferences(null).voiceRate, 1);
  assert.equal(normalizePreferences({ voiceRate: 9 }).voiceRate, 2);
  assert.equal(normalizePreferences({ voicePitch: 0.1 }).voicePitch, 0.5);
  assert.equal(normalizePreferences({ conversationSilenceMs: 999 }).conversationSilenceMs, CONVERSATION_SILENCE.min);
  assert.equal(normalizePreferences({ conversationListenMs: 999999 }).conversationListenMs, CONVERSATION_LISTEN.max);
  assert.equal(normalizePreferences({ displaySwitchMode: 'nope' }).displaySwitchMode, 'ask');
  assert.equal(normalizePreferences({ locale: 'de' }).locale, 'system');
  assert.equal(normalizePreferences({ notifications: { errors: false } }).notifications.errors, false);
  assert.equal(normalizePreferences({ notifications: { errors: false } }).notifications.permissions, true);
  assert.equal(displaySwitchModeLabel('always-when-foreground'), 'Always when foreground');
});

test('connections normalize to one active entry and page size', () => {
  const config = normalizeConnections({
    pageSize: 47,
    entries: [
      { id: 'a', name: 'A', url: 'http://a:4096', type: 'local', active: true },
      { id: 'b', name: 'B', url: 'http://b:4096', type: 'tunnel', active: true },
      { id: 'bad', name: '', url: '' },
    ],
  });
  assert.equal(config.entries.length, 2);
  assert.equal(config.entries[0].active, true);
  assert.equal(config.entries[1].active, undefined);
  assert.equal(config.pageSize, 50);
});

test('connections add, edit, activate and remove', () => {
  assert.equal(validateConnection({ name: '', url: 'http://x' }), 'Name is required.');
  assert.equal(validateConnection({ name: 'x', url: 'ftp://x' }), 'Use an http(s) server URL.');
  assert.equal(validateConnection({ name: 'x', url: 'http://x' }), null);

  let config = normalizeConnections({ entries: [], pageSize: 25 });
  config = addConnection(config, { name: ' Raxxar ', url: 'http://127.0.0.1:4096/' }, { idFactory: () => 'one' });
  assert.equal(config.entries[0].id, 'one');
  assert.equal(config.entries[0].url, 'http://127.0.0.1:4096');
  assert.equal(activeConnection(config)?.id, 'one');

  config = addConnection(config, { name: 'Tunnel', url: 'https://tunnel.example', type: 'tunnel' }, { idFactory: () => 'two' });
  assert.equal(config.entries.length, 2);
  assert.equal(activeConnection(config)?.id, 'one');

  config = updateConnection(config, 'one', { name: 'Local' });
  assert.equal(config.entries[0].name, 'Local');

  config = activateConnection(config, 'two');
  assert.equal(activeConnection(config)?.id, 'two');

  config = removeConnection(config, 'two');
  assert.equal(config.entries.length, 1);
  assert.equal(activeConnection(config)?.id, 'one');
});

test('local AI catalog and normalization are stable', () => {
  assert.equal(modelById(DEFAULT_MODEL_ID)?.name, 'Gemma 4 E2B');
  assert.equal(LOCAL_MODELS.length, 5);
  assert.match(formatBytes(2_588_147_712), /GiB$/);
  assert.equal(normalizeLocalAi({ modelId: 'unknown' }).modelId, 'unknown');
  assert.equal(normalizeLocalAi({ modelId: '  ' }).modelId, '');
  assert.equal(normalizeLocalAi({ contextBudget: 1 }).contextBudget, 1024);
  assert.equal(normalizeLocalAi({ contextBudget: 999999 }).contextBudget, 131072);
});

test('local AI client reports an honest unavailable state without an adapter', async () => {
  const client = createLocalAiClient({ ...normalizeLocalAi(null), runtimeBaseUrl: '' });
  const status = await client.probe();
  assert.equal(status.available, false);
  assert.match(status.reason, /No desktop Local AI runtime/);
  await assert.rejects(() => client.download('gemma-4-e2b'), /No desktop Local AI runtime/);
});

test('local AI client probes a configured adapter', async () => {
  const calls: string[] = [];
  const fakeFetch = (async (url: string) => {
    calls.push(String(url));
    return {
      ok: true,
      json: async () => ({ ok: true, backend: 'ollama', device: 'raxxar', loadedModelId: 'gemma-4-e2b' }),
    };
  }) as unknown as typeof fetch;
  const client = createLocalAiClient(
    { ...normalizeLocalAi(null), runtimeBaseUrl: 'http://127.0.0.1:8790/' },
    { fetch: fakeFetch },
  );
  const status = await client.probe();
  assert.equal(status.available, true);
  assert.equal(status.backend, 'ollama');
  assert.equal(status.loadedModelId, 'gemma-4-e2b');
  assert.equal(calls[0], 'http://127.0.0.1:8790/status');
});

test('desktop notifications stay off without a browser Notification API', () => {
  assert.equal(notificationsSupported(), false);
  assert.equal(notificationPermission(), 'unsupported');
  assert.equal(notify('completed', 'Done', 'A turn finished'), false);
});

test('notification policy requires permission, a category and an unfocused tab', () => {
  const base = { enabled: true, supported: true, permission: 'granted' as const, focused: false, visible: false };
  assert.equal(shouldNotify(base), true);
  assert.equal(shouldNotify({ ...base, focused: true, visible: true }), false);
  assert.equal(shouldNotify({ ...base, enabled: false }), false);
  assert.equal(shouldNotify({ ...base, permission: 'denied' }), false);
  assert.equal(shouldNotify({ ...base, permission: 'unsupported' }), false);
  assert.equal(shouldNotify({ ...base, supported: false }), false);
});

test('preferences defaults match the mobile cockpit defaults', () => {
  assert.equal(PREFERENCES_DEFAULTS.conversationSilenceMs, 3000);
  assert.equal(PREFERENCES_DEFAULTS.conversationListenMs, 20000);
  assert.equal(PREFERENCES_DEFAULTS.displaySwitchMode, 'ask');
  assert.equal(PREFERENCES_DEFAULTS.notifications.permissions, true);
  assert.equal(PREFERENCES_DEFAULTS.notifications.completed, false);
});
