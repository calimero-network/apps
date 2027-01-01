import { THEME_COLOR, type ThemeStore } from "./theme";

/**
 * What keeps an app's first paint from matching its theme store: `page` is its
 * index.html, `init` its `public/theme-init.js`. Empty when the two agree.
 */
export function themeInitProblems(store: ThemeStore, { page, init }: { page: string; init: string }): string[] {
  const script = page.search(/src="[^"]*theme-init\.js"/);
  const app = page.search(/<script[^>]*type="module"/);
  return [
    script === -1 || script > app ? "index.html does not load theme-init.js before the app" : "",
    page.includes(THEME_COLOR.light) ? "" : `index.html's theme-color is not ${THEME_COLOR.light}`,
    init.includes(store.key) ? "" : `theme-init.js does not read ${store.key}`,
    init.includes(THEME_COLOR.dark) ? "" : `theme-init.js does not set ${THEME_COLOR.dark} for dark`,
  ].filter(Boolean);
}
