import { themeStore, useThemeStore } from '@calimero-apps/glass/theme';
import { tokens } from '@calimero-apps/workspace';

export { AppThemeProvider, tokens, type Tokens } from '@calimero-apps/workspace';

/** Light or dark, remembered for this app; `public/theme-init.js` applies the same key before the first paint. */
export const themeChoice = themeStore('mero-issue-tracker:theme');
export const useTheme = () => useThemeStore(themeChoice);

/** Ordered issue statuses (match the backend + e2e). */
export const STATUSES = ['Open', 'In progress', 'Blocked', 'Done'] as const;
/** What an issue is. A bug also says who it affects and how to reproduce it. */
export const KINDS = ['Task', 'Bug', 'Request'] as const;

export const KIND_COLOR: Record<string, string> = {
  Task: '#3d7bd9',
  Bug: '#d5475f',
  Request: '#8a63d2',
};

/** Ordered issue priorities, low → urgent. */
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

/** Status-dot colour per status. */
export const STATUS_COLOR: Record<string, string> = {
  Open: tokens.color.open,
  'In progress': tokens.color.high,
  Blocked: tokens.color.urgent,
  Done: tokens.color.done,
};

/** Priority-glyph colour per priority. */
export const PRIORITY_COLOR: Record<string, string> = {
  low: tokens.color.low,
  medium: tokens.color.medium,
  high: tokens.color.high,
  urgent: tokens.color.urgent,
};
