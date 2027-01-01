import React from 'react';
import styled from 'styled-components';
import { useThemeStore, type ThemeStore } from '@calimero-apps/glass/theme';

import { tokens as t } from './tokens';
import { IconMoon, IconSun } from './icons';

/** Sun / moon button in the top bar: flips the app between light and dark. */
export function ThemeToggle({ store, className }: { store: ThemeStore; className?: string }): React.ReactElement {
  const { theme, toggleTheme } = useThemeStore(store);
  const label = theme === 'dark' ? 'Use light theme' : 'Use dark theme';
  return (
    <Btn
      type="button"
      className={className}
      onClick={toggleTheme}
      aria-label={label}
      title={label}
      data-testid="theme-toggle"
    >
      {theme === 'dark' ? <IconSun /> : <IconMoon />}
    </Btn>
  );
}

const Btn = styled.button`
  flex: 0 0 auto; width: 38px; height: 38px; border-radius: ${t.radiusControl};
  display: inline-grid; place-items: center; cursor: pointer;
  color: ${t.color.text2}; background: transparent; border: 1px solid transparent;
  transition: color 150ms ease-out, background 150ms ease-out;
  &:hover { color: ${t.color.text}; background: ${t.color.hover}; }
  &:focus-visible { outline: 2px solid ${t.color.accentText}; outline-offset: 2px; }
`;
