/**
 * Light and dark, chosen by the person: one store per app.
 *
 * Every app opens light; the system's preference is not read. Dark is
 * `data-theme="dark"` on <html>, which glass.css and an app's own tokens switch
 * on, and light removes the mark. The choice is saved under the app's own key,
 * so another app on the same origin cannot flip it, and only when it is made.
 *
 * An app's `public/theme-init.js` does the same before the first paint, so a
 * reload never flashes light: keep its key and colours in step with these.
 */
import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

/** Browser chrome colour (title bar of an installed app, mobile address bar): the glass ground. */
export const THEME_COLOR: Record<Theme, string> = { light: "#f6f7fb", dark: "#0b0e18" };

export interface ThemeStore {
  /** Where the choice is saved. */
  key: string;
  /** What the person last chose, or light. */
  stored(): Theme;
  /** The theme the page is in now; `useThemeStore` follows it. */
  current(): Theme;
  /** Puts a theme on the page without saving it. */
  apply(theme: Theme): void;
  /** Saves a theme and puts it on the page. */
  set(theme: Theme): void;
  toggle(): void;
  /** Hears every change, another tab's included. */
  subscribe(onChange: () => void): () => void;
}

/** `legacyKey`: where an earlier build kept the choice; moved to `key` on the first read. */
export function themeStore(key: string, { legacyKey }: { legacyKey?: string } = {}): ThemeStore {
  const listeners = new Set<() => void>();

  const stored = (): Theme => {
    try {
      let saved = localStorage.getItem(key);
      if (saved === null && legacyKey) {
        saved = localStorage.getItem(legacyKey);
        if (saved !== null) {
          localStorage.setItem(key, saved);
          localStorage.removeItem(legacyKey);
        }
      }
      return saved === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  };
  const current = (): Theme => (typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light");
  const apply = (theme: Theme) => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (theme === "dark") root.setAttribute("data-theme", "dark");
    else root.removeAttribute("data-theme");
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute("content", THEME_COLOR[theme]));
    for (const listener of [...listeners]) listener();
  };
  const set = (theme: Theme) => {
    try {
      localStorage.setItem(key, theme);
    } catch {
      /* storage unavailable: the choice lasts for this page only */
    }
    apply(theme);
  };
  // One listener for the page, while anyone is listening.
  const onStorage = (event: StorageEvent) => {
    if (event.key === key) apply(stored());
  };
  return {
    key,
    stored,
    current,
    apply,
    set,
    toggle: () => set(current() === "dark" ? "light" : "dark"),
    subscribe: (onChange) => {
      if (listeners.size === 0) window.addEventListener("storage", onStorage);
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) window.removeEventListener("storage", onStorage);
      };
    },
  };
}

/** The active theme and its setters, for a screen. Every caller stays in step. */
export function useThemeStore(store: ThemeStore): { theme: Theme; setTheme: (theme: Theme) => void; toggleTheme: () => void } {
  const theme = useSyncExternalStore(store.subscribe, store.current, () => "light" as Theme);
  return { theme, setTheme: store.set, toggleTheme: store.toggle };
}
