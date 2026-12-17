import { currentConfig, setSnippet, setThemeOverride } from '../persistence.ts';

function hexToRgb(hex: string): string {
  const value = hex.replace('#', '');
  const normalized = value.length === 3 ? value.split('').map(c => c + c).join('') : value;
  const int = parseInt(normalized, 16);
  return `${(int >> 16) & 255} ${(int >> 8) & 255} ${int & 255}`;
}

/** Apply theme tokens as CSS variables; Tailwind's gh-* palette reads the -rgb variants. */
export function applyTheme(tokens: Record<string, string>): void {
  Object.entries(tokens).forEach(([name, value]) => {
    document.documentElement.style.setProperty(`--gh-${name}`, value);
    if (/^#[0-9a-f]{6}$/i.test(value)) {
      document.documentElement.style.setProperty(`--gh-${name}-rgb`, hexToRgb(value));
    }
  });
}

function applySnippets(snippets: Record<string, string>): void {
  let style = document.getElementById('rls-snippets') as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = 'rls-snippets';
    document.head.appendChild(style);
  }
  style.textContent = Object.values(snippets).join('\n');
}

export type GlassesProfile = 'auto' | 'off' | 'on';

/** Larger type and hit targets for an external display; no menu is hidden. */
export function applyGlassesProfile(mode: GlassesProfile): void {
  const wideDisplay = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(min-width: 1600px)').matches;
  const active = mode === 'on' || (mode === 'auto' && wideDisplay);
  document.documentElement.dataset.glasses = active ? 'on' : 'off';
}

export function initTheme(): void {
  const config = currentConfig();
  applyTheme(config.theme);
  applySnippets(config.snippets);
  applyGlassesProfile(config.daemon.voice?.glasses || 'auto');
}

export function applyThemeOverride(tokens: Record<string, string>): void {
  setThemeOverride(tokens);
  applyTheme(tokens);
}

export function applySnippetOverride(name: string, css: string): void {
  setSnippet(name, css);
  const config = currentConfig();
  applySnippets(config.snippets);
}
