declare module '@novnc/novnc' {
  export interface RFBOptions {
    shared?: boolean;
    credentials?: Record<string, string>;
    wsProtocols?: string[];
    repeaterID?: string;
  }

  export default class RFB {
    constructor(target: HTMLElement, url: string, options?: RFBOptions);
    disconnect(): void;
  }
}
