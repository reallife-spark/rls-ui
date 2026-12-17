import type {
  DisplaySwitchMode, LocalePreference, NotificationPreferences, PreferencesConfig,
} from '../types.ts';

export const DISPLAY_SWITCH_MODES: readonly DisplaySwitchMode[] = ['ask', 'off', 'always-when-foreground'];
export const LOCALE_PREFERENCES: readonly LocalePreference[] = ['system', 'en', 'zh-Hans', 'ru'];

export const CONVERSATION_SILENCE = { min: 1000, max: 10000, step: 1000 } as const;
export const CONVERSATION_LISTEN = { min: 5000, max: 60000, step: 5000 } as const;
export const VOICE_RATE = { min: 0.5, max: 2, step: 0.1 } as const;
export const VOICE_PITCH = { min: 0.5, max: 2, step: 0.1 } as const;

/** Same defaults as the mobile `COCKPIT_SETTINGS_DEFAULTS` plus the desktop adaptations. */
export const PREFERENCES_DEFAULTS: PreferencesConfig = {
  locale: 'system',
  compactHeader: false,
  notifications: {
    permissions: true,
    questions: true,
    completed: false,
    errors: true,
    connection: true,
  },
  security: {
    requireBiometric: false,
    requireBiometricForMessages: false,
  },
  crashReporting: false,
  voiceType: '',
  voiceRate: 1,
  voicePitch: 1,
  conversationMode: false,
  conversationSilenceMs: 3000,
  conversationListenMs: 20000,
  conversationBubble: true,
  displaySwitchMode: 'ask',
};

function clampWindow(value: unknown, fallback: number, range: { min: number; max: number; step: number }): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const stepped = Math.round(number / range.step) * range.step;
  return Math.min(range.max, Math.max(range.min, stepped));
}

function multiplier(value: unknown, fallback: number, range: { min: number; max: number; step: number }): number {
  return Math.round(clampWindow(value, fallback, range) * 10) / 10;
}

export function normalizeDisplaySwitchMode(value: unknown): DisplaySwitchMode {
  return DISPLAY_SWITCH_MODES.find(mode => mode === value) ?? PREFERENCES_DEFAULTS.displaySwitchMode;
}

export function normalizeLocale(value: unknown): LocalePreference {
  return LOCALE_PREFERENCES.find(locale => locale === value) ?? PREFERENCES_DEFAULTS.locale;
}

function normalizeNotifications(value: unknown): NotificationPreferences {
  const input = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof NotificationPreferences, unknown>>;
  const base = PREFERENCES_DEFAULTS.notifications;
  return {
    permissions: typeof input.permissions === 'boolean' ? input.permissions : base.permissions,
    questions: typeof input.questions === 'boolean' ? input.questions : base.questions,
    completed: typeof input.completed === 'boolean' ? input.completed : base.completed,
    errors: typeof input.errors === 'boolean' ? input.errors : base.errors,
    connection: typeof input.connection === 'boolean' ? input.connection : base.connection,
  };
}

/** Normalize persisted or imported preferences without dropping unknown desktop fields. */
export function normalizePreferences(value: unknown): PreferencesConfig {
  const input = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof PreferencesConfig, unknown>>;
  const security = (input.security && typeof input.security === 'object' ? input.security : {}) as Record<string, unknown>;
  return {
    locale: normalizeLocale(input.locale),
    compactHeader: typeof input.compactHeader === 'boolean' ? input.compactHeader : PREFERENCES_DEFAULTS.compactHeader,
    notifications: normalizeNotifications(input.notifications),
    security: {
      requireBiometric: typeof security.requireBiometric === 'boolean'
        ? security.requireBiometric : PREFERENCES_DEFAULTS.security.requireBiometric,
      requireBiometricForMessages: typeof security.requireBiometricForMessages === 'boolean'
        ? security.requireBiometricForMessages : PREFERENCES_DEFAULTS.security.requireBiometricForMessages,
    },
    crashReporting: typeof input.crashReporting === 'boolean' ? input.crashReporting : PREFERENCES_DEFAULTS.crashReporting,
    voiceType: typeof input.voiceType === 'string' ? input.voiceType.trim() : PREFERENCES_DEFAULTS.voiceType,
    voiceRate: multiplier(input.voiceRate, PREFERENCES_DEFAULTS.voiceRate, VOICE_RATE),
    voicePitch: multiplier(input.voicePitch, PREFERENCES_DEFAULTS.voicePitch, VOICE_PITCH),
    conversationMode: typeof input.conversationMode === 'boolean'
      ? input.conversationMode : PREFERENCES_DEFAULTS.conversationMode,
    conversationSilenceMs: clampWindow(
      input.conversationSilenceMs, PREFERENCES_DEFAULTS.conversationSilenceMs, CONVERSATION_SILENCE,
    ),
    conversationListenMs: clampWindow(
      input.conversationListenMs, PREFERENCES_DEFAULTS.conversationListenMs, CONVERSATION_LISTEN,
    ),
    conversationBubble: typeof input.conversationBubble === 'boolean'
      ? input.conversationBubble : PREFERENCES_DEFAULTS.conversationBubble,
    displaySwitchMode: normalizeDisplaySwitchMode(input.displaySwitchMode),
  };
}

export function displaySwitchModeLabel(mode: DisplaySwitchMode): string {
  if (mode === 'always-when-foreground') return 'Always when foreground';
  return mode === 'ask' ? 'Ask' : 'Off';
}
