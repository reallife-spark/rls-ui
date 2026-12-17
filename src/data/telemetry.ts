import { clamp } from '../state.ts';
import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export interface TelemetryProcess {
  name: string;
  pid: number;
  gpuMem?: string;
}

export interface ClusterSample {
  id: string;
  cpu: number;
  gpu: number;
  mem: number;
  vram: string;
  temp: number;
  role: string;
  // F07 detail: optional so the simulated provider still type-checks.
  cores?: number[];
  processes?: TelemetryProcess[];
  throttled?: boolean;
  stale?: boolean;
  cpuHistory?: number[];
  gpuHistory?: number[];
}

export interface TelemetryStatus {
  available: boolean;
  live: boolean;
  connected: boolean;
  stale: boolean;
  reconnects: number;
}

export interface TelemetryProvider {
  sample(): ClusterSample[];
  subscribe(handler: (samples: ClusterSample[]) => void): () => void;
  start(): void;
  stop(): void;
  status?(): TelemetryStatus;
  drop?(): void; // test hook: simulate a socket drop
}

export const TELEMETRY_HISTORY = 24;
export const TELEMETRY_STALE_MS = 4000;

export const CLUSTER_NODES: ClusterSample[] = [
  { id: 'raxxar', cpu: 34, gpu: 88, mem: 62, vram: '18/24 GB', temp: 64, role: 'Personal workstation · CUDA GPU' },
  { id: 'agx32', cpu: 21, gpu: 64, mem: 41, vram: '41/64 GB', temp: 52, role: 'AGX Xavier peer · unified memory' },
  { id: 'agx64', cpu: 47, gpu: 73, mem: 58, vram: '48/64 GB', temp: 59, role: 'AGX Xavier master · unified memory' },
  { id: 'vmfarm', cpu: 52, gpu: 0, mem: 28, vram: '0/4 GB', temp: 44, role: 'Sandbox / KVM host' },
];

const offlineStatus = (): TelemetryStatus => ({
  available: false, live: false, connected: false, stale: false, reconnects: 0,
});

/** Bounded per-node history used for the strip's real sparklines. */
export class TelemetryHistory {
  private records = new Map<string, { cpu: number[]; gpu: number[] }>();

  constructor(private readonly length: number = TELEMETRY_HISTORY) {}

  push(id: string, cpu: number, gpu: number): void {
    const record = this.records.get(id) ?? { cpu: [], gpu: [] };
    record.cpu.push(cpu);
    record.gpu.push(gpu);
    if (record.cpu.length > this.length) record.cpu.shift();
    if (record.gpu.length > this.length) record.gpu.shift();
    this.records.set(id, record);
  }

  get(id: string): { cpu: number[]; gpu: number[] } {
    const record = this.records.get(id);
    return record ? { cpu: [...record.cpu], gpu: [...record.gpu] } : { cpu: [], gpu: [] };
  }

  clear(): void {
    this.records.clear();
  }
}

export interface TelemetryTimers {
  setInterval(handler: () => void, ms: number): number;
  clearInterval(id: number): void;
  setTimeout(handler: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

export interface TelemetryOptions {
  WebSocketCtor?: typeof WebSocket;
  historyLength?: number;
  staleMs?: number;
  now?: () => number;
  timers?: TelemetryTimers;
}

export interface SimulatedTelemetryOptions {
  intervalMs?: number;
  random?: () => number;
  timers?: TelemetryTimers;
}

const browserTimers = (): TelemetryTimers => ({
  setInterval: (handler, ms) => window.setInterval(handler, ms),
  clearInterval: id => window.clearInterval(id),
  setTimeout: (handler, ms) => window.setTimeout(handler, ms),
  clearTimeout: id => window.clearTimeout(id),
});

/** Phase-1 provider: simulated samples behind the seam a live agent implements. */
export class SimulatedTelemetryProvider implements TelemetryProvider {
  private handlers = new Set<(samples: ClusterSample[]) => void>();
  private timer: number | null = null;
  private readonly timers: TelemetryTimers;
  private readonly intervalMs: number;
  private readonly random: () => number;

  constructor(options: SimulatedTelemetryOptions = {}) {
    this.timers = options.timers ?? browserTimers();
    this.intervalMs = options.intervalMs ?? 1500;
    this.random = options.random ?? Math.random;
  }

  status(): TelemetryStatus {
    return offlineStatus();
  }

  sample(): ClusterSample[] {
    return CLUSTER_NODES;
  }

  subscribe(handler: (samples: ClusterSample[]) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = this.timers.setInterval(() => {
      CLUSTER_NODES.forEach(node => {
        node.cpu = Math.round(clamp(node.cpu + (this.random() * 10 - 5), 5, 98));
        node.gpu = Math.round(clamp(node.gpu + (this.random() * 12 - 6), 0, 100));
      });
      this.handlers.forEach(handler => handler(CLUSTER_NODES));
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer !== null) this.timers.clearInterval(this.timer);
    this.timer = null;
  }
}

function validSample(value: unknown): value is ClusterSample {
  if (!value || typeof value !== 'object') return false;
  const sample = value as Record<string, unknown>;
  if (!(typeof sample.id === 'string' && sample.id.length > 0 &&
    typeof sample.cpu === 'number' && Number.isFinite(sample.cpu) &&
    typeof sample.gpu === 'number' && Number.isFinite(sample.gpu) &&
    typeof sample.mem === 'number' && Number.isFinite(sample.mem) &&
    typeof sample.vram === 'string' && typeof sample.temp === 'number' &&
    typeof sample.role === 'string')) return false;
  if (sample.cores !== undefined && (!Array.isArray(sample.cores) ||
      !sample.cores.every(core => typeof core === 'number' && Number.isFinite(core)))) return false;
  if (sample.processes !== undefined && (!Array.isArray(sample.processes) ||
      !sample.processes.every(process => process && typeof process === 'object' &&
        typeof (process as Record<string, unknown>).name === 'string' &&
        typeof (process as Record<string, unknown>).pid === 'number'))) return false;
  if (sample.throttled !== undefined && typeof sample.throttled !== 'boolean') return false;
  if (sample.stale !== undefined && typeof sample.stale !== 'boolean') return false;
  return true;
}

/** Live telemetry over the daemon's loopback WebSocket; no address in src/. */
export class WebSocketTelemetryProvider implements TelemetryProvider {
  private handlers = new Set<(samples: ClusterSample[]) => void>();
  private history: TelemetryHistory;
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private staleTimer: number | null = null;
  private latest: ClusterSample[] = [];
  private lastSampleAt = 0;
  private attempts = 0;
  private started = false;
  private stopped = false;
  private connected = false;
  private stale = false;
  private reconnects = 0;
  private readonly url: string;
  private readonly staleMs: number;
  private readonly historyLength: number;
  private readonly now: () => number;
  private readonly timers: TelemetryTimers;

  constructor(config: DaemonConfig, private readonly options: TelemetryOptions = {}) {
    const base = new URL((config.baseUrl ?? '').trim().replace(/\/+$/, ''));
    base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    base.pathname = '/ws/telemetry';
    base.search = '';
    base.hash = '';
    this.url = base.toString();
    this.historyLength = options.historyLength ?? TELEMETRY_HISTORY;
    this.history = new TelemetryHistory(this.historyLength);
    this.staleMs = options.staleMs ?? TELEMETRY_STALE_MS;
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? browserTimers();
  }

  status(): TelemetryStatus {
    return {
      available: true, live: true, connected: this.connected,
      stale: this.stale, reconnects: this.reconnects,
    };
  }

  sample(): ClusterSample[] {
    return this.latest;
  }

  subscribe(handler: (samples: ClusterSample[]) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.staleTimer = this.timers.setInterval(() => this.checkStale(), 1000);
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.started = false;
    this.connected = false;
    if (this.reconnectTimer !== null) this.timers.clearTimeout(this.reconnectTimer);
    if (this.staleTimer !== null) this.timers.clearInterval(this.staleTimer);
    this.reconnectTimer = null;
    this.staleTimer = null;
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState <= 1) socket.close();
  }

  /** Simulate a dropped connection; the close handler schedules the backoff reconnect. */
  drop(): void {
    const socket = this.socket;
    if (socket && socket.readyState <= 1) socket.close();
  }

  private emit(samples: ClusterSample[]): void {
    this.handlers.forEach(handler => handler(samples));
  }

  private checkStale(): void {
    if (!this.latest.length || this.lastSampleAt === 0 || this.stale) return;
    if (this.now() - this.lastSampleAt > this.staleMs) {
      this.stale = true;
      this.emit(this.latest.map(sample => ({ ...sample, stale: true })));
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    this.reconnects += 1;
    const delay = Math.min(500 * 2 ** Math.min(this.attempts, 5), 15000);
    this.attempts += 1;
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private connect(): void {
    if (this.stopped) return;
    const Socket = this.options.WebSocketCtor ?? WebSocket;
    let socket: WebSocket;
    try {
      socket = new Socket(this.url);
    } catch {
      // A URL rejected by the WebSocket constructor must not break start().
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      this.connected = true;
      this.attempts = 0;
    });
    socket.addEventListener('message', event => {
      if (this.socket !== socket) return;
      let payload: unknown;
      try { payload = JSON.parse(String(event.data)); } catch { return; }
      if (!Array.isArray(payload) || payload.length === 0 || !payload.every(validSample)) return;
      this.connected = true;
      this.stale = false;
      this.lastSampleAt = this.now();
      this.latest = payload.map(sample => {
        const history = this.history.get(sample.id);
        this.history.push(sample.id, sample.cpu, sample.gpu);
        return { ...sample, cpuHistory: history.cpu.concat(sample.cpu).slice(-this.historyLength),
          gpuHistory: history.gpu.concat(sample.gpu).slice(-this.historyLength), stale: false };
      });
      this.emit(this.latest);
    });
    const dropped = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      // An error event leaves the old socket open unless we close it here.
      if (socket.readyState <= 1) socket.close();
      this.connected = false;
      // Show offline immediately; the periodic check covers a silent peer that
      // never closes the socket.
      this.stale = true;
      if (this.latest.length) this.emit(this.latest.map(sample => ({ ...sample, stale: true })));
      this.scheduleReconnect();
    };
    socket.addEventListener('close', dropped);
    socket.addEventListener('error', dropped);
  }
}

/** No-socket fallback: a working simulated provider keeps the strip alive offline. */
function simulatedFallback(options: TelemetryOptions = {}): TelemetryProvider {
  return new SimulatedTelemetryProvider({ timers: options.timers });
}

export function createTelemetryProvider(
  config: DaemonConfig | null | undefined,
  daemon: DaemonClient,
  options: TelemetryOptions = {},
): TelemetryProvider {
  const status = daemon.status();
  const rawBase = typeof config?.baseUrl === 'string' ? config.baseUrl.trim() : '';
  if (config?.enabled !== true || !rawBase || !status.available ||
      !status.capabilities.includes('telemetry')) {
    return simulatedFallback(options);
  }
  try {
    return new WebSocketTelemetryProvider({ ...config, baseUrl: rawBase }, options);
  } catch {
    // A malformed configured URL must not take the cockpit down.
    return simulatedFallback(options);
  }
}

/** Stable facade so the shell's subscription survives the post-probe provider swap. */
export class TelemetryFacade implements TelemetryProvider {
  private current: TelemetryProvider;
  private unsubscribe: () => void;
  private handlers = new Set<(samples: ClusterSample[]) => void>();
  private started = false;

  constructor(initial: TelemetryProvider) {
    this.current = initial;
    this.unsubscribe = initial.subscribe(samples => this.emit(samples));
  }

  status(): TelemetryStatus {
    return this.current.status?.() ?? offlineStatus();
  }

  drop(): void {
    this.current.drop?.();
  }

  sample(): ClusterSample[] {
    return this.current.sample();
  }

  subscribe(handler: (samples: ClusterSample[]) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  start(): void {
    this.started = true;
    this.current.start();
  }

  stop(): void {
    this.started = false;
    this.current.stop();
  }

  swap(next: TelemetryProvider): void {
    if (next === this.current) return;
    // Stop the old emitter first; the simulated provider's timer would
    // otherwise keep mutating shared samples with no subscriber.
    this.current.stop();
    this.unsubscribe();
    this.current = next;
    this.unsubscribe = next.subscribe(samples => this.emit(samples));
    if (this.started) next.start();
  }

  private emit(samples: ClusterSample[]): void {
    this.handlers.forEach(handler => handler(samples));
  }
}
