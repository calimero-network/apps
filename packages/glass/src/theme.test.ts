import { beforeEach, describe, expect, it, vi } from "vitest";

import { themeInitProblems } from "./testing";
import { THEME_COLOR, themeStore } from "./theme";

const KEY = "app:theme-test";
const html = document.documentElement;
const meta = document.head.appendChild(document.createElement("meta"));
meta.name = "theme-color";

beforeEach(() => {
  localStorage.clear();
  html.removeAttribute("data-theme");
});

describe("themeStore", () => {
  it("is light unless dark was saved", () => {
    const store = themeStore(KEY);
    expect(store.stored()).toBe("light");
    localStorage.setItem(KEY, "sepia");
    expect(store.stored()).toBe("light");
    localStorage.setItem(KEY, "dark");
    expect(store.stored()).toBe("dark");
  });

  it("puts a theme on the page and the browser chrome without saving it", () => {
    const store = themeStore(KEY);
    store.apply("dark");
    expect(store.current()).toBe("dark");
    expect(html.getAttribute("data-theme")).toBe("dark");
    expect(meta.content).toBe(THEME_COLOR.dark);
    store.apply("light");
    expect(html.hasAttribute("data-theme")).toBe(false);
    expect(meta.content).toBe(THEME_COLOR.light);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("saves a choice and tells every subscriber until they leave", () => {
    const store = themeStore(KEY);
    const [a, b] = [vi.fn(), vi.fn()];
    const leave = store.subscribe(a);
    store.subscribe(b);
    store.toggle();
    expect(store.stored()).toBe("dark");
    leave();
    store.toggle();
    expect(store.stored()).toBe("light");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it("follows another tab's choice for this app only", () => {
    const store = themeStore(KEY);
    const heard = vi.fn();
    // The first to listen leaving must not stop the rest hearing it.
    store.subscribe(() => {})();
    const first = store.subscribe(() => {});
    store.subscribe(heard);
    first();
    localStorage.setItem(KEY, "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "another-app:theme" }));
    expect(heard).not.toHaveBeenCalled();
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    expect(store.current()).toBe("dark");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("moves a choice saved under an old key, unless there is a newer one", () => {
    localStorage.setItem("old", "dark");
    expect(themeStore(KEY, { legacyKey: "old" }).stored()).toBe("dark");
    expect(localStorage.getItem("old")).toBeNull();
    expect(localStorage.getItem(KEY)).toBe("dark");
    localStorage.setItem(KEY, "light");
    localStorage.setItem("old", "dark");
    expect(themeStore(KEY, { legacyKey: "old" }).stored()).toBe("light");
  });

  it("still switches when storage is blocked", () => {
    const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const store = themeStore(KEY);
    store.set("dark");
    expect(store.current()).toBe("dark");
    blocked.mockRestore();
  });
});

it("themeInitProblems: names what the first paint would get wrong", () => {
  const store = themeStore(KEY);
  const page = `<meta name="theme-color" content="#f6f7fb" /><script src="./theme-init.js"></script><script type="module" src="./src/main.tsx"></script>`;
  const init = `if (localStorage.getItem("${KEY}") === "dark") paint("#0b0e18")`;
  expect(themeInitProblems(store, { page, init })).toEqual([]);
  expect(themeInitProblems(store, { page: "", init: "" })).toHaveLength(4);
  expect(themeInitProblems(store, { page: page.split("").reverse().join(""), init })).not.toEqual([]);
});
