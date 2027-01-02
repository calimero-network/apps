import { themeStore, useThemeStore } from '@calimero-apps/glass/theme';

export { AppThemeProvider, tokens, type Tokens } from '@calimero-apps/workspace';

/** Light or dark, remembered for this app; `public/theme-init.js` applies the same key before the first paint. */
export const themeChoice = themeStore('mero-support:theme');
export const useTheme = () => useThemeStore(themeChoice);
