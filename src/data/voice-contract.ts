// Platform-neutral pieces of the Voice Contract shared with whisper and rls-mobile.
// The sanitizer must stay byte-for-byte equivalent to the Go bridge's
// internal/speech.Sanitize: non-greedy fenced blocks become the spoken
// placeholder, markdown decoration is stripped, and the result is trimmed.

export function sanitizeForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/[*`#_]/g, '')
    .trim();
}

/** Silence and intentional cancellation are outcomes, not errors. */
export function isBenignSpeechError(code: string | undefined): boolean {
  return code === 'no-speech' || code === 'aborted';
}

export interface SpeakOnIdleInput {
  previousStatus: 'busy' | 'idle' | null;
  status: 'busy' | 'idle';
  aborted: boolean;
  errored: boolean;
  text: string;
}

/**
 * A cancelled or failed run also reaches idle, so idle alone is not a
 * completion. Returns sanitized text exactly once for a genuine busy→idle turn.
 */
export function speechTextOnIdle(input: SpeakOnIdleInput): string | null {
  if (input.previousStatus !== 'busy' || input.status !== 'idle') return null;
  if (input.aborted || input.errored) return null;
  const text = sanitizeForSpeech(input.text);
  return text || null;
}
