import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMonitorCommand, matchHost, resolveMonitorCommand, validateMonitorDraft,
} from '../src/data/monitor.ts';
import type { MonitorTarget } from '../src/types.ts';

const patterns = [
  { match: 'agx*', command: 'jtop' },
  { match: '*', command: 'htop' },
];

const existing: MonitorTarget[] = [
  { id: 'raxxar', label: 'raxxar', host: '', user: '', port: 0, command: 'htop' },
];

test('monitor host patterns pick jtop for the Jetsons and htop elsewhere', () => {
  assert.equal(matchHost('agx*', 'agx32'), true);
  assert.equal(matchHost('agx*', 'vmfarm'), false);
  assert.equal(resolveMonitorCommand('agx64', patterns), 'jtop');
  assert.equal(resolveMonitorCommand('vmfarm', patterns), 'htop');
  assert.equal(resolveMonitorCommand('agx32', patterns, 'top'), 'top');
  assert.equal(resolveMonitorCommand('agx32', patterns, 'rm -rf /'), 'jtop');
});

test('monitor validation rejects shell metacharacters and bad ports', () => {
  const badHost = validateMonitorDraft(
    { label: '', host: 'agx32; rm -rf /', user: '', port: '', command: 'auto' }, patterns, existing);
  assert.equal(badHost.ok, false);
  const badUser = validateMonitorDraft(
    { label: '', host: 'agx32', user: '-oProxyCommand=evil', port: '', command: 'auto' }, patterns, existing);
  assert.equal(badUser.ok, false);
  const badPort = validateMonitorDraft(
    { label: '', host: 'agx32', user: '', port: '70000', command: 'auto' }, patterns, existing);
  assert.equal(badPort.ok, false);
});

test('monitor validation creates a unique allow-listed target', () => {
  const result = validateMonitorDraft(
    { label: 'AGX 32', host: 'agx32', user: '', port: '22', command: 'auto' }, patterns, existing);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.target.id, 'agx-32');
  assert.equal(result.target.command, 'jtop');
  assert.equal(result.target.custom, true);

  const duplicate = validateMonitorDraft(
    { label: 'AGX 32', host: 'agx32', user: '', port: '', command: 'auto' }, patterns,
    [...existing, result.target]);
  assert.equal(duplicate.ok, true);
  if (duplicate.ok) assert.equal(duplicate.target.id, 'agx-32-2');

  const emptyPort = validateMonitorDraft(
    { label: 'AGX 33', host: 'agx33', user: '', port: '', command: 'auto' }, patterns, existing);
  assert.equal(emptyPort.ok, true);
  if (emptyPort.ok) assert.equal(emptyPort.target.port, 22);
});

test('monitor commands stay local or use a quoted ssh command', () => {
  assert.equal(buildMonitorCommand(existing[0]), 'htop');
  const remote = buildMonitorCommand({
    id: 'agx32', label: 'agx32', host: 'agx32', user: '', port: 22, command: 'jtop',
  });
  assert.equal(remote, "ssh -t -o ConnectTimeout=8 agx32 'jtop; exec bash -l'");
  const custom = buildMonitorCommand({
    id: 'edge', label: 'edge', host: '192.168.178.50', user: 'raxxar', port: 2222, command: 'htop',
  });
  assert.equal(custom, "ssh -t -o ConnectTimeout=8 -p 2222 raxxar@192.168.178.50 'htop; exec bash -l'");
  const unknown = buildMonitorCommand({
    id: 'x', label: 'x', host: 'edge', user: '', port: 0, command: 'rm -rf /',
  });
  assert.equal(unknown, "ssh -t -o ConnectTimeout=8 edge 'htop; exec bash -l'");
});
