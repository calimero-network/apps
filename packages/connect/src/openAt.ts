/**
 * The place in an app that another app's page points at: Hyperfeed opens a
 * row's app at `?open=<instance>&item=<id>`, where `item` is whatever that
 * app's own contract put in the note's `item` field. It names a place and
 * nothing else, so a link anyone writes can only show what you already reach.
 */
export interface OpenAt {
  /** The app instance. */
  app: string;
  /** The thing in it, or empty for the instance itself. */
  item: string;
  /** The part of that thing, where the app has such places: cells of a sheet. */
  range?: string;
}

const KEY = "calimero:open-at";
const APP = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_ITEM = 256;

/** The query that opens `at`, `?` included. */
export function openQuery(at: OpenAt): string {
  const q = new URLSearchParams({ open: at.app });
  if (at.item) q.set("item", at.item);
  return `?${q}`;
}

/**
 * Takes the place off the page's address, before the router reads it, and
 * keeps it for this tab: signing in may leave the page and come back.
 */
export function captureOpenAt(): void {
  const url = new URL(window.location.href);
  const app = url.searchParams.get("open");
  if (app === null) return;
  const item = url.searchParams.get("item") ?? "";
  url.searchParams.delete("open");
  url.searchParams.delete("item");
  window.history.replaceState(window.history.state, "", url);
  keepOpenAt({ app, item });
}

/** Keeps `at` for this tab as the place to open, for an app whose own address names one. */
export function keepOpenAt(at: OpenAt): void {
  try {
    if (APP.test(at.app) && at.item.length <= MAX_ITEM) sessionStorage.setItem(KEY, JSON.stringify(at));
  } catch {
    // No storage: the app opens on its front page.
  }
}

/** The place kept, without taking it: for a screen to know somewhere is still to be opened. */
export function openAtPending(): OpenAt | null {
  try {
    const at = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Partial<OpenAt> | null;
    if (typeof at?.app !== "string" || typeof at.item !== "string") return null;
    return { app: at.app, item: at.item, ...(typeof at.range === "string" && at.range && { range: at.range }) };
  } catch {
    return null;
  }
}

/** The place kept, once: gone afterwards, so a reload stays where the person went since. */
export function takeOpenAt(): OpenAt | null {
  const at = openAtPending();
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
  return at;
}
