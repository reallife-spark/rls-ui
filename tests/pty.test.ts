import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createPtyProvider,
  decodeBase64,
  encodeBase64,
  getPtyProvider,
  setPtyProvider,
} from '../src/data/pty.ts';
import { isCockpitCommand, updateCommandLine } from '../src/data/pty-commands.ts';
import type { DaemonStatus } from '../src/data/daemon.ts';
import type { DaemonConfig } from '../src/types.ts';

const enabled: DaemonConfig = { baseUrl: 'http://127.0.0.1:8787/', enabled: true };
const live: DaemonStatus = { available: true, version: '0.1.0', capabilities: ['files', 'graph', 'pty'] };
const noPty: DaemonStatus = { available: true, version: '0.1.0', capabilities: ['files', 'graph'] };
const daemon = (status: DaemonStatus) => ({ status: () => status, probe: async () => status });

interface FakeEvent { data?: string }

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  listeners = new Map<string, Array<(event: FakeEvent) => void>>();

  constructor(public url: string) { FakeSocket.instances.push(this); }

  addEventListener(type: string, handler: (event: FakeEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) || []), handler]);
  }

  send(value: string): void { this.sent.push(value); }
  close(): void { this.readyState = 3; this.emit('close', {}); }
  emit(type: string, event: FakeEvent): void { this.listeners.get(type)?.forEach(handler => handler(event)); }
}

const socketCtor = () => FakeSocket as unknown as typeof WebSocket;

test('offline providers never open a socket', () => {
  let created = 0;
  class Never { constructor() { created += 1; } }
  const options = { WebSocketCtor: Never as unknown as typeof WebSocket };
  createPtyProvider({ baseUrl: 'http://127.0.0.1:8787', enabled: false }, daemon(live), options);
  createPtyProvider(enabled, daemon({ ...live, available: false }), options);
  createPtyProvider(enabled, daemon(noPty), options);
  createPtyProvider({ baseUrl: '', enabled: true }, daemon(live), options);
  const provider = createPtyProvider(enabled, daemon(noPty), options);
  provider.start('/tmp', 80, 24);
  provider.write('echo hi\n');
  assert.equal(created, 0);
  assert.equal(provider.status().available, false);
});

test('live provider connects to the daemon path and sends a cwd-scoped start', () => {
  FakeSocket.instances = [];
  const provider = createPtyProvider(enabled, daemon(live), { WebSocketCtor: socketCtor() });
  assert.deepEqual(provider.status(), { available: true, live: true });
  provider.start('/repo', 100, 30);
  const socket = FakeSocket.instances[0];
  socket.emit('open', {});
  assert.equal(socket.url, 'ws://127.0.0.1:8787/ws/pty');
  assert.deepEqual(JSON.parse(socket.sent[0]), { type: 'start', cwd: '/repo', cols: 100, rows: 30 });
  provider.write('echo hi\n');
  provider.resize(120, 40);
  assert.deepEqual(JSON.parse(socket.sent[1]), { type: 'data', data: encodeBase64('echo hi\n') });
  assert.deepEqual(JSON.parse(socket.sent[2]), { type: 'resize', cols: 120, rows: 40 });
});

test('live provider decodes data, cwd and exit messages', () => {
  FakeSocket.instances = [];
  const provider = createPtyProvider(enabled, daemon(live), { WebSocketCtor: socketCtor() });
  const chunks: string[] = [];
  const cwds: string[] = [];
  const exits: number[] = [];
  provider.onData(bytes => chunks.push(new TextDecoder().decode(bytes)));
  provider.onCwd(cwd => cwds.push(cwd));
  provider.onExit(code => exits.push(code));
  provider.start('/repo', 80, 24);
  const socket = FakeSocket.instances[0];
  socket.emit('open', {});
  const message = (value: unknown) => socket.emit('message', { data: JSON.stringify(value) });
  message({ type: 'data', data: encodeBase64('\x1b[32mready') });
  message({ type: 'cwd', cwd: '/repo/sub' });
  message({ type: 'exit', code: 7 });
  assert.deepEqual(chunks, ['\x1b[32mready']);
  assert.deepEqual(cwds, ['/repo/sub']);
  assert.deepEqual(exits, [7]);
});

test('base64 round trips UTF-8 terminal text', () => {
  assert.equal(new TextDecoder().decode(decodeBase64(encodeBase64('Grüße 中文\n'))), 'Grüße 中文\n');
});

test('cockpit verbs are intercepted and ordinary shell lines are not', () => {
  for (const command of ['help', 'cd home', 'GRAPH 3D', 'focus a.go', 'vm', 'studio', 'clear', 'ls']) {
    assert.equal(isCockpitCommand(command), true, command);
  }
  // Commands the spec says must run in the real shell, even when they start
  // with a cockpit verb.
  for (const command of ['echo hi', 'ls -la', 'ls *.go', 'help gcc', 'clear -x',
    'ls | sort', 'cd x && make', 'git status', 'cat a.txt', '']) {
    assert.equal(isCockpitCommand(command), false, command);
  }
  assert.equal(updateCommandLine('gr', 'ü'), 'grü');
  assert.equal(updateCommandLine('grü', '\x7f'), 'gr');
  assert.equal(updateCommandLine('grü', '\x15'), '');
  assert.equal(updateCommandLine('help', '\x03'), ''); // Ctrl-C
  assert.equal(updateCommandLine('help', '\x0c'), ''); // Ctrl-L
  assert.equal(updateCommandLine('', 'help\x03'), ''); // embedded control byte in a chunk
  assert.equal(updateCommandLine('abc', '\x7f\x7f'), 'a'); // multiple backspaces
  assert.equal(updateCommandLine('', 'ab\x7f'), 'a'); // interleaved backspace
  assert.equal(updateCommandLine('', 'help\x7f'), 'hel'); // no false cockpit intercept
  assert.equal(updateCommandLine('abc', '\x1b[A'), 'abc'); // cursor keys
  assert.equal(updateCommandLine('a', 'a\x1b[A'), 'a'); // mixed ESC chunk ignored
});

test('the active PTY provider follows a late daemon probe', () => {
  setPtyProvider(createPtyProvider(enabled, daemon(noPty)));
  assert.equal(getPtyProvider().status().available, false);
  setPtyProvider(createPtyProvider(enabled, daemon(live), { WebSocketCtor: socketCtor() }));
  assert.equal(getPtyProvider().status().live, true);
  setPtyProvider(createPtyProvider(enabled, daemon(noPty)));
});
