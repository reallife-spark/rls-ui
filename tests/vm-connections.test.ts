import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createVmConnection, defaultPurpose, loadVmConnections, markVmConnectionUsed, normalizeEnvProfiles,
  normalizeVmConnections, redactVmConnectionForLog, removeVmConnection, saveVmConnections, sortVmConnections,
  upsertVmConnection,
} from '../src/data/vm-connections.ts';

function storage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => { value = next; },
    read: () => value,
  };
}

test('connection normalization rejects empty ids/labels and defaults kind and purpose', () => {
  assert.equal(createVmConnection({ label: '' }, 1), null);
  const connection = createVmConnection({ label: 'Lab box', kind: 'vm', createdAt: 10 }, 10);
  assert.equal(connection?.kind, 'vm');
  assert.equal(connection?.purpose, 'Managed VM');
  assert.equal(connection?.createdAt, 10);
  assert.equal(defaultPurpose('vnc'), 'VNC control (visual)');
});

test('upsert, remove, mark-used and sort keep one row per id', () => {
  const first = createVmConnection({ id: 'a', label: 'A', kind: 'docker', createdAt: 1 }, 1)!;
  const second = createVmConnection({ id: 'b', label: 'B', kind: 'vnc', createdAt: 2 }, 2)!;
  let list = upsertVmConnection([], first, 1);
  list = upsertVmConnection(list, second, 2);
  list = upsertVmConnection(list, { ...first, label: 'A renamed' }, 3);
  assert.equal(list.length, 2);
  assert.equal(list.find(item => item.id === 'a')?.label, 'A renamed');
  assert.equal(list.find(item => item.id === 'a')?.createdAt, 1);
  list = markVmConnectionUsed(list, 'a', 50);
  assert.equal(sortVmConnections(list)[0].id, 'a');
  assert.deepEqual(removeVmConnection(list, 'a').map(item => item.id), ['b']);
  assert.deepEqual(redactVmConnectionForLog(list[0]), { id: 'a', label: 'A renamed', kind: 'docker', purpose: 'Managed container' });
});

test('storage round-trips connections and drops duplicate ids', () => {
  const store = storage();
  const connection = createVmConnection({ id: 'a', label: 'A' }, 1)!;
  saveVmConnections([connection, connection], store);
  assert.deepEqual(loadVmConnections(store).map(item => item.id), ['a']);
  assert.deepEqual(loadVmConnections(storage('not json')), []);
  assert.deepEqual(normalizeVmConnections([{ id: 'a' }, null, { id: 'a', label: 'A' }]).map(item => item.id), ['a']);
});

test('env profiles never keep secret-looking keys', () => {
  const profiles = normalizeEnvProfiles([
    { id: 'p', label: 'Profile', values: { WORKDIR: '/repo', API_TOKEN: 'x', password: 'y', SAFE: 'ok' } },
  ]);
  assert.deepEqual(profiles, [{ id: 'p', label: 'Profile', values: { WORKDIR: '/repo', SAFE: 'ok' } }]);
});
