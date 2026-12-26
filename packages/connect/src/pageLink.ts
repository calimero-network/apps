/**
 * Two apps' pages, open side by side, agreeing on one thing.
 *
 * A page may call only its own app, so what concerns two apps takes two
 * pages: the first opens the second from a click ({@link findPage}) with a
 * mark on its address ({@link capturePageMark}); the second asks its opener
 * what it wants ({@link askOpener}), the first answers ({@link offerTo}), and
 * the second says what came of it. Each takes a message only from the window
 * it knows AND from the other app's own origin, which the cluster derives
 * from the package ({@link appOrigins}). So a link someone sends can open the
 * second page, but never tell it anything.
 */
import { clusterName, findHome, homeOrigin, homeUrl } from "./home";
import type { ClientRoutes } from "./routes";
import type { Target } from "./target";

const HELLO_EVERY_MS = 500;

/** Where a development page finds the others: `{ "<package>": "<origin>" }` (`VITE_CALIMERO_APP_ORIGINS`). */
export type DevOrigins = Record<string, string>;

export function devOrigins(raw: unknown): DevOrigins {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const all = JSON.parse(raw) as unknown;
    if (!all || typeof all !== "object") return {};
    return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

/**
 * The origins `pkg` is served on beside the page at `href`: its own on this
 * apps domain, and the one naming this cluster (one and the same on
 * Hyperfeed's own addresses). Empty where the page is on no
 * apps host and `dev` does not name it.
 */
export function appOrigins(pkg: string, href: string, target: Target | null | undefined, dev: DevOrigins = {}): string[] {
  const cluster = clusterName(target);
  const own = cluster ? homeOrigin(href, cluster, pkg) : null;
  const all = [own, homeOrigin(href, null, pkg)].filter((o): o is string => o !== null);
  if (all.length > 0) return [...new Set(all)];
  return dev[pkg] ? [dev[pkg]] : [];
}

/**
 * The address of `pkg`'s page beside this one, or `null` where the cluster
 * has no such app. Ask before the click: a browser opens a window only from it.
 */
export async function findPage(
  client: ClientRoutes<{ packages: "get" }>,
  target: Target | null | undefined,
  pkg: string,
  dev: DevOrigins = {},
): Promise<string | null> {
  const at = await findHome(client, target, { package: pkg });
  if (at) return homeUrl(at.origin, at.version, null);
  return dev[pkg] ? `${dev[pkg]}/` : null;
}

export type Win = Pick<Window, "addEventListener" | "removeEventListener">;
export type Peer = Pick<Window, "postMessage"> | null;
type Data = Record<string, unknown>;

const type = (kind: string, what: "hello" | "offer" | "done") => `calimero:${kind}-${what}`;

/**
 * The first page: answers the page in `popup` with `offer`, until `signal`
 * aborts. `onDone` hears what the other page says came of it.
 */
export function offerTo(
  kind: string,
  popup: Peer,
  origins: readonly string[],
  offer: object,
  onDone: (data: Data) => void,
  signal: AbortSignal,
  win: Win = window,
): void {
  const hear = (e: MessageEvent) => {
    if (!popup || e.source !== popup || !origins.includes(e.origin)) return;
    const data = e.data as Data | null;
    if (data?.type === type(kind, "hello")) popup.postMessage({ type: type(kind, "offer"), ...offer }, e.origin);
    if (data?.type === type(kind, "done")) onDone(data);
  };
  win.addEventListener("message", hear);
  signal.addEventListener("abort", () => win.removeEventListener("message", hear), { once: true });
}

/** An offer the second page got, and how to say what came of it. */
export interface Asked<T> {
  offer: T;
  done: (data: object) => void;
}

/**
 * The second page: what its opener offers, or `null` when no page on
 * `origins` answers within `waitMs`. `read` takes the offer apart, `null` for
 * one that makes no sense.
 */
export function askOpener<T>(
  kind: string,
  opener: Peer,
  origins: readonly string[],
  read: (data: Data) => T | null,
  waitMs = 8_000,
  win: Win = window,
): Promise<Asked<T> | null> {
  if (!opener || origins.length === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    // Says only that this page is ready; a window on any other origin gets nothing.
    const hello = () => origins.forEach((o) => opener.postMessage({ type: type(kind, "hello") }, o));
    const end = (got: Asked<T> | null) => {
      clearInterval(again);
      clearTimeout(late);
      win.removeEventListener("message", hear);
      resolve(got);
    };
    const hear = (e: MessageEvent) => {
      if (e.source !== opener || !origins.includes(e.origin)) return;
      const data = e.data as Data | null;
      const offer = data?.type === type(kind, "offer") ? read(data) : null;
      if (offer !== null) end({ offer, done: (said) => opener.postMessage({ type: type(kind, "done"), ...said }, e.origin) });
    };
    win.addEventListener("message", hear);
    const again = setInterval(hello, HELLO_EVERY_MS);
    const late = setTimeout(() => end(null), waitMs);
    hello();
  });
}

/** Before anything renders: notes under `key` that another app's page opened this one with `hash`, and takes the mark off the address. */
export function capturePageMark(hash: string, key: string, loc: Location = window.location, storage: Storage = sessionStorage): void {
  if (loc.hash !== hash) return;
  try {
    storage.setItem(key, "1");
  } catch {
    return;
  }
  window.history.replaceState(null, "", loc.pathname + loc.search);
}

/** Whether this tab carries the mark, kept through a sign-in. */
export function pageMarked(key: string, storage: Pick<Storage, "getItem"> = sessionStorage): boolean {
  try {
    return storage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function dropPageMark(key: string, storage: Pick<Storage, "removeItem"> = sessionStorage): void {
  try {
    storage.removeItem(key);
  } catch {
    /* nothing kept */
  }
}
