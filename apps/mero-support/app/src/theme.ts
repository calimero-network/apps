import React, { useCallback, useSyncExternalStore } from 'react';
import { ThemeProvider } from 'styled-components';

/* ══════════════════════════════════════════════════════════════════════════
 * Light / dark, chosen by the person.
 *
 * Light is the default for everyone; dark is the glass "smoked glass" look,
 * switched by `data-theme="dark"` on <html> (glass.css and index.css both key
 * their dark values off it). The choice is remembered under THEME_STORAGE_KEY.
 *
 * index.html carries an inline copy of `readStoredTheme` + `applyTheme` so the
 * saved theme is on <html> before the first paint and a reload never flashes
 * light; keep the key and the colours in step with it. The landing page's own
 * toggle writes the same key (scripts/landing/apps.config.mjs), so a choice
 * made there carries through sign-in.
 * ════════════════════════════════════════════════════════════════════════ */

export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'mero-support:theme';

const THEME_EVENT = 'mero-support:theme-change';

/** Browser chrome colour (PWA title bar, mobile address bar): the glass ground. */
export const THEME_COLOR: Record<Theme, string> = {
  light: '#f6f6f2',
  dark: '#131215',
};

export function readStoredTheme(): Theme {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** The theme <html> is in right now. */
export function currentTheme(): Theme {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

/** Put a theme on <html> (and the browser chrome) without remembering it. */
export function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme === 'dark') root.setAttribute('data-theme', 'dark');
  else root.removeAttribute('data-theme');
  document
    .querySelectorAll('meta[name="theme-color"]')
    .forEach((meta) => meta.setAttribute('content', THEME_COLOR[theme]));
}

/** Remember a theme and apply it; every `useTheme` caller follows. */
export function setTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /* storage unavailable: the choice lasts for this page only */
  }
  applyTheme(theme);
  window.dispatchEvent(new Event(THEME_EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(THEME_EVENT, onChange);
  // Another tab changed it: follow along.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    applyTheme(readStoredTheme());
    onChange();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(THEME_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** The active theme plus setters. Every caller stays in step. */
export function useTheme(): { theme: Theme; setTheme: (theme: Theme) => void; toggleTheme: () => void } {
  const theme = useSyncExternalStore(subscribe, currentTheme, () => 'light' as Theme);
  const toggleTheme = useCallback(() => setTheme(currentTheme() === 'dark' ? 'light' : 'dark'), []);
  return { theme, setTheme, toggleTheme };
}

/* ══════════════════════════════════════════════════════════════════════════
 * Mero Support design tokens: the Calimero brand book (@calimero-apps/glass/calimero.css).
 *
 * Every colour is a `var(--ms-*)` reference. index.css maps those onto the
 * shared `--glass-*` values, light by default, and onto smoked glass when
 * `<html data-theme="dark">` is set (see `applyTheme` above), so the app views
 * now follow the same light/dark switch as everything else.
 *
 * `accent` is the primary-control fill (the one blue) with `onAccent` text on
 * it; `accentText` is accent-coloured TEXT and marks (links, checks, bars).
 * ════════════════════════════════════════════════════════════════════════ */
export const tokens = {
  color: {
    bg: 'var(--ms-bg)',
    panel: 'var(--ms-panel)',
    /** Frosted frame surface (sidebar, columns, panels). Never for content. */
    glass: 'var(--ms-glass)',
    /** A sunken lane: lighter than a panel. */
    lane: 'var(--ms-lane)',
    raised: 'var(--ms-raised)',
    raised2: 'var(--ms-raised2)',
    hover: 'var(--ms-hover)',
    border: 'var(--ms-border)',
    borderStrong: 'var(--ms-border-strong)',
    edge: 'var(--ms-edge)',
    text: 'var(--ms-text)',
    text2: 'var(--ms-text2)',
    text3: 'var(--ms-text3)',
    accent: 'var(--ms-accent)',
    accentHover: 'var(--ms-accent-hover)',
    accentText: 'var(--ms-accent-text)',
    accentDim: 'var(--ms-accent-dim)',
    accentBorder: 'var(--ms-accent-border)',
    onAccent: 'var(--ms-on-accent)',
    /** Dark text on the bright avatar swatches, in both themes. */
    onSwatch: '#131215',
    scrim: 'var(--ms-scrim)',
    urgent: 'var(--ms-urgent)',
    high: 'var(--ms-high)',
    medium: 'var(--ms-medium)',
    low: 'var(--ms-low)',
    done: 'var(--ms-done)',
    goodBg: 'var(--ms-good-bg)',
    badBg: 'var(--ms-bad-bg)',
    logBg: 'var(--ms-log-bg)',
    // Semantic destructive colour (delete/remove). A muted red, distinct from
    // the accent; `dangerBorder` is its translucent hairline variant.
    danger: 'var(--ms-danger)',
    dangerBorder: 'var(--ms-danger-border)',
  },
  shadow: 'var(--ms-shadow)',
  shadowFloat: 'var(--ms-shadow-float)',
  /** Solid content card on glass; `shadowLift` is its hover. */
  shadowCard: 'var(--ms-shadow-card)',
  shadowLift: 'var(--ms-shadow-lift)',
  /** Soft focus halo for inputs. */
  focus: 'var(--ms-focus)',
  blur: 'var(--glass-blur)',
  radius: '8px',
  radiusSm: '8px',
  radiusModal: '14px',
  radiusLg: '14px',
  /** Buttons, inputs, tabs. `radiusPill` is for tags, counts and avatars only. */
  radiusControl: 'var(--glass-radius-control)',
  radiusPill: '999px',
  font: {
    sans: 'var(--glass-font)',
    mono: 'var(--glass-mono)',
  },
} as const;

export type Tokens = typeof tokens;

/** Wraps the app in the glass token theme (brief: ThemeProvider in App.tsx). */
export function AppThemeProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  return React.createElement(ThemeProvider, { theme: tokens }, children);
}
