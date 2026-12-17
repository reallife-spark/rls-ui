import { sanitizeForSpeech } from './voice-contract.ts';

export type SpeechProvider = 'piper' | 'browser' | 'none';

export interface SpeechSynthesisLike {
  speak(utterance: { text: string; lang: string; rate?: number; pitch?: number; voice?: string }): void;
  cancel(): void;
}

export interface AudioPlayerLike {
  play(wav: ArrayBuffer): Promise<void>;
  stop(): void;
}

export interface SpeechOutputStatus {
  available: boolean;
  provider: SpeechProvider;
  muted: boolean;
}

export interface SpeechOutputOptions {
  /** Browser-reachable daemon origin; empty means platform synthesis only. */
  piperUrl?: string;
  lang?: string;
  /** Browser synthesis playback rate and pitch (1 is natural). */
  rate?: number;
  pitch?: number;
  /** Preferred platform voice name or id; empty keeps the engine default. */
  voiceName?: string;
  fetch?: typeof fetch;
  synthesis?: SpeechSynthesisLike;
  player?: AudioPlayerLike;
  timeoutMs?: number;
}

export interface SpeechOutput {
  status(): SpeechOutputStatus;
  speak(text: string): Promise<SpeechProvider>;
  stop(): void;
  mute(muted: boolean): void;
  close(): void;
}

/** Wrap Piper's raw S16_LE PCM in the minimal RIFF/WAVE header browsers can play. */
export function pcmToWav(pcm: ArrayBuffer, sampleRate = 22050, channels = 1, bitsPerSample = 16): ArrayBuffer {
  const bytes = new Uint8Array(pcm);
  const dataSize = bytes.length;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeText = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  const byteRate = sampleRate * channels * bitsPerSample / 8;
  const blockAlign = channels * bitsPerSample / 8;
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeText(36, 'data');
  view.setUint32(40, dataSize, true);
  new Uint8Array(buffer, 44).set(bytes);
  return buffer;
}

function browserSynthesis(): SpeechSynthesisLike | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  return {
    speak: utterance => {
      const u = new SpeechSynthesisUtterance(utterance.text);
      u.lang = utterance.lang;
      if (typeof utterance.rate === 'number') u.rate = utterance.rate;
      if (typeof utterance.pitch === 'number') u.pitch = utterance.pitch;
      if (utterance.voice) {
        const match = window.speechSynthesis.getVoices().find(voice =>
          voice.name === utterance.voice || voice.voiceURI === utterance.voice);
        if (match) u.voice = match;
      }
      window.speechSynthesis.speak(u);
    },
    cancel: () => window.speechSynthesis.cancel(),
  };
}

/** HTML audio element player; raw PCM is converted by pcmToWav first. */
function browserPlayer(): AudioPlayerLike | null {
  if (typeof Audio === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return null;
  let current: HTMLAudioElement | null = null;
  return {
    async play(wav) {
      current?.pause();
      const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      const audio = new Audio(url);
      current = audio;
      await audio.play();
      audio.addEventListener('ended', () => URL.revokeObjectURL(url), { once: true });
    },
    stop() {
      current?.pause();
      current = null;
    },
  };
}

/**
 * Piper-first spoken output with a platform fallback. Every failure is a
 * fallback signal: voice must never break the conversation itself.
 */
export function createSpeechOutput(options: SpeechOutputOptions = {}): SpeechOutput {
  const origin = (options.piperUrl || '').trim().replace(/\/+$/, '');
  const lang = options.lang || 'en-US';
  const rate = options.rate;
  const pitch = options.pitch;
  const voiceName = options.voiceName;
  const doFetch = options.fetch ?? fetch;
  const synthesis = options.synthesis ?? browserSynthesis();
  const player = options.player ?? browserPlayer();
  const timeoutMs = options.timeoutMs ?? 8000;
  let muted = false;

  const fallback = (text: string): SpeechProvider => {
    if (!synthesis) return 'none';
    synthesis.speak({ text, lang, rate, pitch, voice: voiceName });
    return 'browser';
  };

  return {
    status() {
      const provider: SpeechProvider = origin ? 'piper' : synthesis ? 'browser' : 'none';
      return { available: provider !== 'none' && !muted, provider, muted };
    },
    async speak(text) {
      const clean = sanitizeForSpeech(text);
      if (!clean || muted) return 'none';
      if (origin) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await doFetch(`${origin}/api/voice/synthesize`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: clean }),
            signal: controller.signal,
          });
          if (!response.ok) return fallback(clean);
          const raw = await response.arrayBuffer();
          if (!player || raw.byteLength === 0) return fallback(clean);
          await player.play(pcmToWav(raw));
          return 'piper';
        } catch {
          return fallback(clean);
        } finally {
          clearTimeout(timer);
        }
      }
      return fallback(clean);
    },
    stop() {
      synthesis?.cancel();
      player?.stop();
    },
    mute(value) {
      muted = value;
      if (muted) this.stop();
    },
    close() {
      this.stop();
    },
  };
}
