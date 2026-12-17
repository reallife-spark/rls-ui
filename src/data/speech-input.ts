import { isBenignSpeechError } from './voice-contract.ts';

/** The subset of the Web Speech API the adapter needs; supplied by the browser or a test double. */
export interface SpeechRecognitionLike {
  readonly supported: boolean;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { resultIndex: number; results: SpeechResultListLike }) => void) | null;
  onerror: ((event: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface SpeechResultListLike {
  length: number;
  item(index: number): { isFinal: boolean; 0: { transcript: string } } | null;
}

export interface SpeechInputState {
  supported: boolean;
  listening: boolean;
  transcript: string;
  error: string | null;
}

export interface SpeechInputHandlers {
  onStart?(): void;
  onResult?(text: string, isFinal: boolean): void;
  onEnd?(finalText: string | null): void;
  onError?(code: string, message: string): void;
}

export interface SpeechInput extends SpeechInputState {
  start(): void;
  stop(): void;
  abort(): void;
  close(): void;
}

/**
 * Platform-neutral start/result/end/error lifecycle. Permission is touched only
 * by start(), aborted and no-speech stay benign, and the final trimmed transcript
 * is delivered once on end. Abort and cleanup are no-ops unless this instance
 * started the listener.
 */
export function createSpeechInput(
  recognition: SpeechRecognitionLike,
  options: { lang?: string } = {},
  handlers: SpeechInputHandlers = {},
): SpeechInput {
  recognition.lang = options.lang || 'en-US';
  recognition.continuous = true;
  recognition.interimResults = true;

  let listening = false;
  let transcript = '';
  let error: string | null = null;
  let startedHere = false;
  let pendingFinal = '';
  let lastErrorCode = '';

  recognition.onstart = () => {
    listening = true;
    error = null;
    transcript = '';
    pendingFinal = '';
    handlers.onStart?.();
  };

  recognition.onresult = event => {
    let finalPart = '';
    let interimPart = '';
    let sawFinal = false;
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results.item(index);
      if (!result) continue;
      const text = result[0]?.transcript || '';
      if (result.isFinal) {
        finalPart += text;
        sawFinal = true;
      } else {
        interimPart += text;
      }
    }
    if (sawFinal) pendingFinal += finalPart;
    transcript = `${pendingFinal}${interimPart}`.trim();
    handlers.onResult?.(transcript, sawFinal);
  };

  recognition.onend = () => {
    listening = false;
    startedHere = false;
    const finalText = pendingFinal.trim();
    pendingFinal = '';
    handlers.onEnd?.(finalText || null);
  };

  recognition.onerror = event => {
    const code = event.error || 'unknown';
    if (isBenignSpeechError(code)) {
      // No-speech and abort are normal outcomes; keep the surface quiet.
      if (code === 'aborted') pendingFinal = '';
      return;
    }
    error = code;
    if (code !== lastErrorCode) {
      lastErrorCode = code;
      handlers.onError?.(code, event.message || code);
    }
  };

  return {
    get supported() { return recognition.supported; },
    get listening() { return listening; },
    get transcript() { return transcript; },
    get error() { return error; },
    start() {
      if (!recognition.supported || listening) return;
      startedHere = true;
      error = null;
      lastErrorCode = '';
      transcript = '';
      pendingFinal = '';
      try {
        recognition.start();
      } catch (cause) {
        startedHere = false;
        error = 'start-failed';
        handlers.onError?.('start-failed', cause instanceof Error ? cause.message : String(cause));
      }
    },
    stop() {
      if (!startedHere || !listening) return;
      recognition.stop();
    },
    abort() {
      if (!startedHere) return;
      startedHere = false;
      listening = false;
      pendingFinal = '';
      recognition.abort();
    },
    close() {
      if (startedHere) {
        startedHere = false;
        listening = false;
        pendingFinal = '';
        recognition.abort();
      }
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
    },
  };
}

/** Browser constructor lookup kept separate so tests never touch window. */
export function browserSpeechRecognition(): SpeechRecognitionLike | null {
  const scope = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  const Ctor = scope.SpeechRecognition || scope.webkitSpeechRecognition;
  if (!Ctor) return null;
  return new Ctor();
}
