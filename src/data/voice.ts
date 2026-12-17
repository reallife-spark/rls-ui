import { currentConfig } from '../persistence.ts';
import { events } from '../state.ts';
import { createSpeechInput, browserSpeechRecognition, type SpeechInput } from './speech-input.ts';
import { createSpeechOutput, type SpeechOutput, type SpeechProvider } from './speech-output.ts';
import type { PreferencesConfig, VoiceConfig } from '../types.ts';

const unsupportedRecognition = {
  supported: false,
  lang: '', continuous: false, interimResults: false,
  onstart: null, onresult: null, onerror: null, onend: null,
  start() {}, stop() {}, abort() {},
};

const recognition = browserSpeechRecognition() || unsupportedRecognition;
const config = currentConfig();
const voiceSettings = config.daemon.voice;

const input: SpeechInput = createSpeechInput(recognition, { lang: voiceSettings?.language }, {
  onStart: () => events.emit('voice:start'),
  onResult: (text, isFinal) => events.emit('voice:result', { text, isFinal }),
  onEnd: text => events.emit('voice:end', { text }),
  onError: (code, message) => events.emit('voice:error', { code, message }),
});

// Start with Piper disabled: a settings value alone is not a capability. Only
// configureVoice() after a successful daemon probe may supply a Piper URL.
let output: SpeechOutput = createSpeechOutput({
  piperUrl: '',
  lang: voiceSettings?.language,
});

/** Piper is used only when the daemon negotiated the voice capability. */
export function configureVoice(
  capabilities: string[],
  settings?: VoiceConfig,
  preferences?: PreferencesConfig,
): void {
  const piperUrl = settings?.enabled && capabilities.includes('voice') ? settings.piperUrl : '';
  output = createSpeechOutput({
    piperUrl,
    lang: settings?.language,
    rate: preferences?.voiceRate,
    pitch: preferences?.voicePitch,
    voiceName: preferences?.voiceType,
  });
  events.emit('voice:output', voiceStatus());
}

export const voiceInput = (): SpeechInput => input;
export const voiceOutput = (): SpeechOutput => output;

export interface VoiceStatus {
  supported: boolean;
  listening: boolean;
  transcript: string;
  error: string | null;
  provider: SpeechProvider;
  muted: boolean;
  glasses: 'auto' | 'off' | 'on';
}

export function voiceStatus(): VoiceStatus {
  return {
    supported: input.supported,
    listening: input.listening,
    transcript: input.transcript,
    error: input.error,
    ...output.status(),
    glasses: voiceSettings?.glasses || 'auto',
  };
}

export function closeVoice(): void {
  input.close();
  output.close();
}
