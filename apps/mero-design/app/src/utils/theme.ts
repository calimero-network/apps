import { themeStore, useThemeStore } from "@calimero-apps/glass/theme";

export type { Theme } from "@calimero-apps/glass/theme";

/** Light or dark, remembered for this app; `public/theme-init.js` applies the same key before the first paint. */
export const themeChoice = themeStore("mero-design:theme");
export const useTheme = () => useThemeStore(themeChoice);
