/** The noVNC framebuffer seam. The browser only ever connects to the daemon's
 *  loopback websocket proxy; the guest's VNC port is not browser-reachable and
 *  no CDN script is used. The real RFB client is imported lazily so offline
 *  tests and the Node test runner never load browser-only modules. */
export interface Framebuffer {
  disconnect(): void;
}

export type FramebufferFactory = (target: HTMLElement, url: string) => Framebuffer;

let injected: FramebufferFactory | null = null;

/** Inject a factory for tests; pass null to restore the self-hosted noVNC client. */
export function setFramebufferFactory(factory: FramebufferFactory | null): void {
  injected = factory;
}

function toWebSocketUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new Error(`unsupported framebuffer URL scheme ${url.protocol}`);
  }
  return url.toString();
}

export async function attachFramebuffer(target: HTMLElement, proxyUrl: string): Promise<Framebuffer> {
  const url = toWebSocketUrl(proxyUrl);
  if (injected) return injected(target, url);
  const { default: RFB } = await import('@novnc/novnc');
  return new RFB(target, url);
}
