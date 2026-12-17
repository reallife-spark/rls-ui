import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TELEMETRY_HISTORY,
  SimulatedTelemetryProvider,
  TelemetryFacade,
  TelemetryHistory,
  WebSocketTelemetryProvider,
  createTelemetryProvider,
  type ClusterSample,
  type TelemetryProvider,
  type TelemetryStatus,
  type TelemetryTimers,
} from '../src/data/telemetry.ts';
import type { DaemonClient, DaemonStatus } from '../src/data/daemon.ts';
import type { DaemonConfig } from '../src/types.ts';

const enabled: DaemonConfig = { baseUrl: 'http://127.0.0.1:8787/', enabled: true };
const live: DaemonStatus = {
  available: true, version: '0.1.0', capabilities: ['files', 'graph', 'telemetry'],
};
const daemon = (status: DaemonStatus): DaemonClient => ({
  status: () => status, probe: async () => status,
});

interface FakeEvent { data?: string }

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 1;
  closed = 0;
  listeners = new Map<string, Array<(event: FakeEvent) => void>>();

  constructor(public url: string) { FakeSocket.instances.push(this); }

  addEventListener(type: string, handler: (event: FakeEvent) => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(handler);
    this.listeners.set(type, existing);
  }

  fire(type: string, event: FakeEvent = {}): void {
    (this.listeners.get(type) ?? []).forEach(handler => handler(event));
  }

  close(): void {
    this.closed += 1;
    this.readyState = 3;
    this.fire('close');
  }

  message(payload: unknown): void {
    this.fire('message', { data: JSON.stringify(payload) });
  }
}

class FakeTimers implements TelemetryTimers {
  intervals = new Map<number, () => void>();
  timeouts = new Map<number, { handler: () => void; delay: number }>();
  private nextId = 1;

  setInterval(handler: () => void, _ms: number): number {
    const id = this.nextId++;
    this.intervals.set(id, handler);
    return id;
  }

  clearInterval(id: number): void { this.intervals.delete(id); }

  setTimeout(handler: () => void, delay: number): number {
    const id = this.nextId++;
    this.timeouts.set(id, { handler, delay });
    return id;
  }

  clearTimeout(id: number): void { this.timeouts.delete(id); }

  tick(): void { [...this.intervals.values()].forEach(handler => handler()); }

  fireNextTimeout(): number | null {
    const entry = [...this.timeouts.entries()][0];
    if (!entry) return null;
    this.timeouts.delete(entry[0]);
    entry[1].handler();
    return entry[1].delay;
  }
}

const sample = (id: string, cpu: number): ClusterSample => ({
  id, cpu, gpu: cpu / 2, mem: 40, vram: 'n/a', temp: 50, role: 'test node',
});

const socketCtor = FakeSocket as unknown as typeof WebSocket;

test('telemetry history is bounded per node', () => {
  const history = new TelemetryHistory(3);
  for (const value of [10, 20, 30, 40]) history.push('raxxar', value, value / 2);
  assert.deepEqual(history.get('raxxar').cpu, [20, 30, 40]);
  assert.deepEqual(history.get('raxxar').gpu, [10, 15, 20]);
  assert.deepEqual(history.get('unknown'), { cpu: [], gpu: [] });
  history.clear();
  assert.deepEqual(history.get('raxxar'), { cpu: [], gpu: [] });
  assert.equal(TELEMETRY_HISTORY, 24);
});

test('simulated provider keeps emitting offline and stops its timer', () => {
  const timers = new FakeTimers();
  const provider = new SimulatedTelemetryProvider({ timers, random: () => 0.9 });
  const seen: number[] = [];
  provider.subscribe(samples => seen.push(samples[0].cpu));
  const before = provider.sample()[0].cpu;
  provider.start();
  timers.tick();
  assert.notEqual(provider.sample()[0].cpu, before);
  assert.equal(seen.length, 1, 'started provider did not emit a sample');
  assert.equal(timers.intervals.size, 1);
  provider.stop();
  assert.equal(timers.intervals.size, 0, 'stop did not clear the timer');
});

test('factory stays offline unless daemon, capability and address are all present', () => {
  FakeSocket.instances = [];
  const offlineDaemon = daemon({ available: false, version: '', capabilities: [] });
  const noCapability = daemon({ ...live, capabilities: ['files'] });

  const cases: Array<[DaemonConfig | null | undefined, DaemonClient]> = [
    [undefined, daemon(live)],
    [null, daemon(live)],
    [{ ...enabled, enabled: false }, daemon(live)],
    [{ ...enabled, baseUrl: '   ' }, daemon(live)],
    [enabled, offlineDaemon],
    [enabled, noCapability],
    [{ ...enabled, baseUrl: 'not a url' }, daemon(live)],
  ];
  for (const [config, client] of cases) {
    const provider = createTelemetryProvider(config, client);
    assert.equal(provider.status?.().available, false);
  }
  assert.equal(FakeSocket.instances.length, 0, 'offline selection opened a socket');

  const online = createTelemetryProvider(enabled, daemon(live), { WebSocketCtor: socketCtor });
  assert.equal(online.status?.().live, true);
  assert.equal(FakeSocket.instances.length, 0, 'constructor opens no socket before start');

  // Offline selection must keep the simulated strip alive, not freeze it.
  const timers = new FakeTimers();
  const fallback = createTelemetryProvider(null, daemon(live), { timers });
  const seen: ClusterSample[][] = [];
  fallback.subscribe(samples => seen.push(samples));
  fallback.start();
  timers.tick();
  assert.equal(seen.length, 1, 'offline fallback did not emit');
  assert.equal(fallback.status?.().available, false);
  assert.equal(FakeSocket.instances.length, 0);
});

test('live provider rejects malformed payloads and builds rolling history', () => {
  FakeSocket.instances = [];
  const provider = new WebSocketTelemetryProvider(enabled, {
    WebSocketCtor: socketCtor, timers: new FakeTimers(), historyLength: 3,
  });
  const received: ClusterSample[][] = [];
  provider.subscribe(samples => received.push(samples));
  provider.start();
  const socket = FakeSocket.instances[0];
  assert.match(socket.url, /^ws:\/\/127\.0\.0\.1:8787\/ws\/telemetry$/);

  socket.fire('message', { data: 'not json' });
  socket.fire('message', { data: '{"id":"bad"}' });
  socket.fire('message', { data: '[]' });
  socket.fire('message', { data: JSON.stringify([{ ...sample('bad', 1), cores: 'not-an-array' }]) });
  assert.equal(received.length, 0);

  socket.message([sample('raxxar', 10), sample('agx32', 20)]);
  assert.deepEqual(received[0][0].cpuHistory, [10]);
  socket.message([sample('raxxar', 30), sample('agx32', 40)]);
  assert.deepEqual(received[1][0].cpuHistory, [10, 30]);
  socket.message([sample('raxxar', 50), sample('agx32', 60)]);
  assert.deepEqual(received[2][0].cpuHistory, [10, 30, 50]);
  socket.message([sample('raxxar', 70), sample('agx32', 80)]);
  assert.deepEqual(received[3][0].cpuHistory, [30, 50, 70]);
  assert.deepEqual(provider.sample()[1].gpuHistory, [20, 30, 40]);
  provider.stop();
  assert.equal(socket.closed, 1);
});

test('URL hash is stripped and a throwing socket constructor goes through backoff', () => {
  FakeSocket.instances = [];
  const timers = new FakeTimers();
  const hashed = createTelemetryProvider(
    { ...enabled, baseUrl: 'http://127.0.0.1:8787/#panel' }, daemon(live),
    { WebSocketCtor: socketCtor, timers },
  );
  hashed.start();
  assert.equal(FakeSocket.instances.length, 1);
  assert.doesNotMatch(FakeSocket.instances[0].url, /#/, 'hash reached the WebSocket URL');
  hashed.stop();

  class ThrowingSocket {
    constructor(_url: string) { throw new Error('constructor rejected URL'); }
  }
  const provider = new WebSocketTelemetryProvider(enabled, {
    WebSocketCtor: ThrowingSocket as unknown as typeof WebSocket, timers,
  });
  assert.doesNotThrow(() => provider.start());
  assert.equal(timers.timeouts.size, 1, 'constructor failure did not schedule a reconnect');
  assert.equal(provider.status().reconnects, 1);
  provider.stop();
});

test('provider marks samples stale after the timeout', () => {
  FakeSocket.instances = [];
  const timers = new FakeTimers();
  let clock = 1000;
  const provider = new WebSocketTelemetryProvider(enabled, {
    WebSocketCtor: socketCtor, timers, now: () => clock, staleMs: 1000,
  });
  const received: ClusterSample[][] = [];
  provider.subscribe(samples => received.push(samples));
  provider.start();
  const socket = FakeSocket.instances[0];
  socket.message([sample('raxxar', 42)]);
  assert.equal(provider.status().stale, false);

  clock += 2000;
  timers.tick();
  assert.equal(provider.status().stale, true);
  assert.equal(received.at(-1)?.[0].stale, true);

  socket.message([sample('raxxar', 43)]);
  assert.equal(provider.status().stale, false);
  assert.equal(received.at(-1)?.[0].stale, false);
  provider.stop();
});

test('socket drop schedules exponential backoff and error+close do not double-fire', () => {
  FakeSocket.instances = [];
  const timers = new FakeTimers();
  const provider = new WebSocketTelemetryProvider(enabled, {
    WebSocketCtor: socketCtor, timers,
  });
  const received: ClusterSample[][] = [];
  provider.subscribe(samples => received.push(samples));
  provider.start();
  const first = FakeSocket.instances[0];
  first.fire('open');
  first.message([sample('raxxar', 7)]);
  first.fire('error');
  assert.equal(received.at(-1)?.[0].stale, true, 'drop did not mark nodes offline');
  assert.equal(provider.status().stale, true);
  first.fire('close');
  assert.equal(timers.timeouts.size, 1, 'error and close scheduled two reconnects');
  assert.equal(timers.fireNextTimeout(), 500);
  assert.equal(FakeSocket.instances.length, 2);
  assert.equal(provider.status().reconnects, 1);

  provider.drop();
  assert.equal(timers.fireNextTimeout(), 1000);
  assert.equal(FakeSocket.instances.length, 3);
  assert.equal(provider.status().reconnects, 2);
  assert.equal(provider.status().connected, false);
  provider.stop();
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 0);
});

test('facade preserves subscribers across a provider swap', () => {
  let emitted = 0;
  let stoppedFirst = false;
  const firstRef: { emit: ((samples: ClusterSample[]) => void) | null } = { emit: null };
  const first: TelemetryProvider = {
    sample: () => [],
    subscribe: handler => {
      firstRef.emit = handler;
      return () => { firstRef.emit = null; };
    },
    start() { /* no-op */ }, stop() { stoppedFirst = true; },
  };
  const facade = new TelemetryFacade(first);
  const seen: ClusterSample[][] = [];
  facade.subscribe(samples => { emitted += 1; seen.push(samples); });
  facade.start();
  firstRef.emit?.([sample('raxxar', 1)]);
  assert.equal(emitted, 1);

  let started = false;
  let stopped = false;
  let unsubscribed = false;
  const second: TelemetryProvider = {
    status: (): TelemetryStatus => ({ available: true, live: true, connected: true, stale: false, reconnects: 0 }),
    sample: () => [sample('agx32', 2)],
    subscribe: handler => {
      handler([sample('agx32', 2)]);
      return () => { unsubscribed = true; };
    },
    start() { started = true; }, stop() { stopped = true; },
  };
  facade.swap(second);
  assert.equal(emitted, 2);
  assert.equal(stoppedFirst, true, 'swap did not stop the old provider');
  assert.equal(started, true, 'swap did not start the new provider');
  assert.equal(facade.status().live, true);
  assert.deepEqual(facade.sample().map(node => node.id), ['agx32']);

  facade.swap(second);
  assert.equal(emitted, 2, 'swap to the same provider re-subscribed');
  facade.stop();
  assert.equal(stopped, true);
  facade.swap(first);
  assert.equal(unsubscribed, true, 'old provider subscription was not released');
});
