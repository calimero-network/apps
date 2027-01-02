import { themeStore, useThemeStore } from '@calimero-apps/glass/theme';

/**
 * App theme — light / dark.
 *
 * The palette is exposed as CSS custom properties (defined in index.css under
 * `:root` and `:root[data-theme="dark"]`), so `C.*` are `var(--c-*)` references
 * that flip automatically when the `data-theme` attribute changes. Every app
 * surface imports `C` from here.
 *
 * `onAccent` is the text/icon colour that sits ON the accent fill (buttons,
 * avatars): the glass on-ink, which flips with the theme like the fill does.
 */
export const C = {
  green: 'var(--c-green)',
  greenHover: 'var(--c-green-hover)',
  greenDeep: 'var(--c-green-deep)',
  greenInk: 'var(--c-green-ink)',
  onAccent: 'var(--c-on-accent)',
  ink: 'var(--c-ink)',
  paper: 'var(--c-paper)',
  paper2: 'var(--c-paper2)',
  line: 'var(--c-line)',
  chrome: 'var(--c-chrome)',
  lineDark: 'var(--glass-line)',
  muted: 'var(--c-muted)',
  mutedSoft: 'var(--c-muted-soft)',
  off: 'var(--c-off)',
  disabled: 'var(--c-disabled)',
  danger: 'var(--c-danger)',
} as const;

/** Light or dark, remembered for this app; `public/theme-init.js` applies the same key before the first paint. */
export const themeChoice = themeStore('mero-sheets:theme', { legacyKey: 'app:theme' });
export const useTheme = () => useThemeStore(themeChoice);
