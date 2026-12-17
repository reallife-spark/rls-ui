/** @type {import('tailwindcss').Config} */
const token = name => `rgb(var(--gh-${name}-rgb) / <alpha-value>)`;

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,js}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        gh: {
          bg: token('bg'),
          panel: token('panel'),
          elevated: token('elevated'),
          border: token('border'),
          hover: token('hover'),
          text: token('text'),
          muted: token('muted'),
          accent: token('accent'),
          purple: token('purple'),
          green: token('green'),
          amber: token('amber'),
          coral: token('coral'),
        },
      },
    },
  },
  plugins: [],
};
