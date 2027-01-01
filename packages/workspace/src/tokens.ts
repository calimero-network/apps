import { createElement, type ReactElement, type ReactNode } from 'react';
import { ThemeProvider } from 'styled-components';

/**
 * The workspace apps' design tokens: Hyperfeed's look (`@calimero-apps/glass/hyperfeed.css`).
 *
 * Every colour is a `var(--ws-*)`; `workspace.css` maps those onto the shared
 * `--glass-*` values, light by default and smoked glass under
 * `<html data-theme="dark">`.
 *
 * `accent` is the primary-control fill (the one blue) with `onAccent` text on
 * it; `accentText` is accent-coloured TEXT and marks (links, checks, bars).
 *
 * `backdrop-filter` (what makes `glass` frosted) turns an element into the
 * containing block of every `position: fixed` descendant, so a dialog, menu or
 * drawer is rendered beside a frosted panel, never inside one.
 */
export const tokens = {
  color: {
    bg: 'var(--ws-bg)',
    panel: 'var(--ws-panel)',
    /** Frosted frame surface (sidebar, columns, panels). Never for content. */
    glass: 'var(--ws-glass)',
    /** Pipeline lane: lighter frost than a panel. */
    lane: 'var(--ws-lane)',
    raised: 'var(--ws-raised)',
    raised2: 'var(--ws-raised2)',
    hover: 'var(--ws-hover)',
    border: 'var(--ws-border)',
    borderStrong: 'var(--ws-border-strong)',
    edge: 'var(--ws-edge)',
    text: 'var(--ws-text)',
    text2: 'var(--ws-text2)',
    text3: 'var(--ws-text3)',
    open: 'var(--ws-open)',
    accent: 'var(--ws-accent)',
    accentHover: 'var(--ws-accent-hover)',
    accentText: 'var(--ws-accent-text)',
    accentDim: 'var(--ws-accent-dim)',
    accentBorder: 'var(--ws-accent-border)',
    onAccent: 'var(--ws-on-accent)',
    /** Dark text on the bright avatar swatches, in both themes. */
    onSwatch: '#0e1222',
    scrim: 'var(--ws-scrim)',
    urgent: 'var(--ws-urgent)',
    high: 'var(--ws-high)',
    medium: 'var(--ws-medium)',
    low: 'var(--ws-low)',
    done: 'var(--ws-done)',
    goodBg: 'var(--ws-good-bg)',
    badBg: 'var(--ws-bad-bg)',
    logBg: 'var(--ws-log-bg)',
    // Semantic destructive colour (delete/remove). A muted red, distinct from
    // the accent; `dangerBorder` is its translucent hairline variant.
    danger: 'var(--ws-danger)',
    dangerBorder: 'var(--ws-danger-border)',
  },
  shadow: 'var(--ws-shadow)',
  shadowFloat: 'var(--ws-shadow-float)',
  /** Solid content card on glass; `shadowLift` is its hover. */
  shadowCard: 'var(--ws-shadow-card)',
  shadowLift: 'var(--ws-shadow-lift)',
  /** Soft focus halo for inputs. */
  focus: 'var(--ws-focus)',
  blur: 'var(--glass-blur)',
  radius: '8px',
  radiusSm: '8px',
  radiusCard: '14px',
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

/** Wraps an app in the token theme. */
export function AppThemeProvider({ children }: { children: ReactNode }): ReactElement {
  return createElement(ThemeProvider, { theme: tokens }, children);
}
