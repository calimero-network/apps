import { themeStore, useThemeStore } from '@calimero-apps/glass/theme';
import { tokens } from '@calimero-apps/workspace';

export { AppThemeProvider, tokens, type Tokens } from '@calimero-apps/workspace';

/** Light or dark, remembered for this app; `public/theme-init.js` applies the same key before the first paint. */
export const themeChoice = themeStore('mero-crm:theme');
export const useTheme = () => useThemeStore(themeChoice);

/** Deal-health colours (see utils/crm dealHealth). */
export const HEALTH_COLOR: Record<string, string> = {
  healthy: tokens.color.done,
  'at-risk': tokens.color.high,
  critical: tokens.color.urgent,
};

/** Due-date tone colours for activity chips. */
export const DUE_COLOR: Record<string, string> = {
  overdue: tokens.color.urgent,
  today: tokens.color.accent,
  soon: tokens.color.text2,
  later: tokens.color.text3,
};
