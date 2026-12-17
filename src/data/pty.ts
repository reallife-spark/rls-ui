import type { DaemonClient } from './daemon.ts';
import type { DaemonConfig } from '../types.ts';

export interface PtyStatus {
  available: boolean;
  live: boolean;
}

export interface PtyProvider {
  status(): PtyStatus;
  start(cwd: string, cols: number, rows: number): void;
  restart(cwd: string, cols: number, rows: number): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  onData(handler: (bytes: Uint8Array) => void): () => void;
  onCwd(handler: (cwd: string) => void): () => void;
  onReady(handler: (cwd: string) => void): () => void;
  onExit(handler: (code: number) => void): () => void;
  close(): void;
}

export interface PtyOptions {
  WebSocketCtor?: typeof WebSocket;
}

const offline = (): PtyProvider => ({
  status: () => ({ available: false, live: false }),
  start() { /* no daemon: the simulated parser stays in charge */ },
  restart() { /* no-op */ },
  write() { /* no-op */ },
  resize() { /* no-op */ },
  onData: () => () => undefined,
  onCwd: () => () => undefined,
  onReady: () => () => undefined,
  onExit: () => () => undefined,
  close() { /* no-op */ },
});

export function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

export function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

interface ServerMessage {
  type?: string;
  data?: string;
  cwd?: string;
  error?: string;
  code?: number;
}

/** Live PTY over the daemon's loopback WebSocket; no address is hardcoded in src/. */
export function createPtyProvider(
  config: DaemonConfig | null | undefined,
  daemon: DaemonClient,
  options: PtyOptions = {},
): PtyProvider {
  const status = daemon.status();
  const rawBase = typeof config?.baseUrl === 'string' ? config.baseUrl.trim() : '';
  if (config?.enabled !== true || !rawBase || !status.available ||
      !status.capabilities.includes('pty')) {
    return offline();
  }
  const base = new URL(rawBase);
  base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  base.pathname = '/ws/pty';
  base.search = '';
  const Socket = options.WebSocketCtor ?? WebSocket;
  const dataHandlers = new Set<(bytes: Uint8Array) => void>();
  const cwdHandlers = new Set<(cwd: string) => void>();
  const readyHandlers = new Set<(cwd: string) => void>();
  const exitHandlers = new Set<(code: number) => void>();
  let socket: WebSocket | null = null;
  let pending: string[] = [];

  const subscribe = <T>(set: Set<T>, handler: T): (() => void) => {
    set.add(handler);
    return () => set.delete(handler);
  };

  const start = (cwd: string, cols: number, rows: number) => {
    if (socket) return;
    const connection = new Socket(base.toString());
    socket = connection;
    connection.addEventListener('open', () => {
      if (socket !== connection) return;
      connection.send(JSON.stringify({ type: 'start', cwd, cols, rows }));
      const queued = pending;
      pending = [];
      queued.forEach(data => connection.send(JSON.stringify({ type: 'data', data: encodeBase64(data) })));
    });
    connection.addEventListener('message', event => {
      let message: ServerMessage;
      try { message = JSON.parse(String(event.data)) as ServerMessage; } catch { return; }
      if (message.type === 'data' && typeof message.data === 'string') {
        const bytes = decodeBase64(message.data);
        dataHandlers.forEach(handler => handler(bytes));
      } else if (message.type === 'cwd' && typeof message.cwd === 'string') {
        cwdHandlers.forEach(handler => handler(message.cwd as string));
      } else if (message.type === 'ready') {
        readyHandlers.forEach(handler => handler(message.cwd ?? ''));
      } else if (message.type === 'exit') {
        exitHandlers.forEach(handler => handler(message.code ?? 0));
      } else if (message.type === 'error') {
        dataHandlers.forEach(handler => handler(new TextEncoder().encode(`\r\n[pty] ${message.error || 'error'}\r\n`)));
      }
    });
    connection.addEventListener('close', () => {
      if (socket === connection) {
        socket = null;
        pending = [];
      }
    });
  };

  const close = () => {
    const connection = socket;
    socket = null;
    pending = [];
    if (connection && connection.readyState <= 1) connection.close();
  };

  return {
    status: () => ({ available: true, live: true }),
    start,
    restart(cwd, cols, rows) {
      close();
      start(cwd, cols, rows);
    },
    write(data) {
      if (socket?.readyState === 1) {
        socket.send(JSON.stringify({ type: 'data', data: encodeBase64(data) }));
      } else if (socket) {
        pending.push(data);
      }
    },
    resize(cols, rows) {
      if (socket?.readyState === 1) {
        socket.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    },
    onData: handler => subscribe(dataHandlers, handler),
    onCwd: handler => subscribe(cwdHandlers, handler),
    onReady: handler => subscribe(readyHandlers, handler),
    onExit: handler => subscribe(exitHandlers, handler),
    close,
  };
}

let provider: PtyProvider = offline();
export const getPtyProvider = (): PtyProvider => provider;
export function setPtyProvider(value: PtyProvider): void {
  provider = value;
  if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('pty:status'));
}
