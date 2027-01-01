/**
 * Connecting an app to the person's Hyperfeed feed, in the browser.
 *
 * It happens by itself. Hyperfeed's page tells an app it opens which feed is the
 * person's: it opens the app's page with {@link CONNECT_HASH}, the app's page asks
 * its opener ({@link askForFeed}) and the feed's page answers ({@link offerFeed}),
 * as `pageLink` has two pages meet; or it sends the feed back with the sign-in it
 * answers (`openAsked` in `@calimero-apps/passkey`). So a link someone sends can
 * open the app, but never make it send a person's messages to a feed that is not
 * theirs. An app the person turned off in Hyperfeed is told of no feed.
 *
 * The app's page remembers the feed ({@link keepFeed}), and {@link syncFeed}
 * connects each chat or board of the person's to it, those they get later too.
 * From then on the app's contract sends the alerts (`packages/feed-link`).
 */
import { grantedTeam, grantsOf } from "./grants";
import { askOpener, capturePageMark, dropPageMark, offerTo, pageMarked, type Peer, type Win } from "./pageLink";
import type { ClientRoutes } from "./routes";
import type { KeyValueStorage } from "./client";

/** Hyperfeed's package id (`apps/hyperfeed/logic/Cargo.toml`). */
export const FEED_PACKAGE = "com.calimero.hyperfeed";

/** What the feed's page adds to the app's address to start connecting. */
export const CONNECT_HASH = "#connect-feed";

const KIND = "feed";

/** A feed, as its page hands it to an app. */
export interface FeedOffer {
  feed: string;
  code: string;
  /** The organization the feed is in: only apps in the same one can reach it. */
  org: string;
  /** Whose feed it is: an app signed in to by someone else does not take it. */
  account: string;
}

/** `d` as an offer, or `null`. */
export function readFeedOffer(d: unknown): FeedOffer | null {
  const { feed, code, org, account } = (d ?? {}) as Partial<Record<keyof FeedOffer, unknown>>;
  return typeof feed === "string" && typeof code === "string" && typeof org === "string" && typeof account === "string"
    ? { feed, code, org, account }
    : null;
}

const KEPT = "calimero:feed:";
/** Fired on `window` once a feed was kept, for a page that is open already. */
export const FEED_KEPT_EVENT = "calimero:feed-kept";

const local = (): KeyValueStorage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/** `applied`: connected to once, so with no link left the person turned it off. */
type Kept = FeedOffer & { applied?: boolean };

/** Remembers the person's feed in an organization, for {@link syncFeed}. */
export function keepFeed(offer: FeedOffer, storage: KeyValueStorage | null = local()): void {
  write(offer, storage);
  globalThis.window?.dispatchEvent(new Event(FEED_KEPT_EVENT));
}

function write(kept: Kept, storage: KeyValueStorage | null): void {
  try {
    storage?.setItem(KEPT + kept.org, JSON.stringify(kept));
  } catch {
    // Nothing kept: the next time Hyperfeed opens this app, it is told again.
  }
}

/** `account`'s feed in `org`, as this browser was told. */
function read(org: string, account: string | undefined, storage: KeyValueStorage | null): Kept | null {
  try {
    const raw = JSON.parse(storage?.getItem(KEPT + org) ?? "null") as { applied?: unknown } | null;
    const offer = readFeedOffer(raw);
    return offer && offer.account === account ? { ...offer, applied: raw?.applied === true } : null;
  } catch {
    return null;
  }
}

export function forgetFeed(org: string, storage: KeyValueStorage | null = local()): void {
  try {
    storage?.removeItem(KEPT + org);
  } catch {
    // Its code no longer works anyway once the person turned the feed off.
  }
}

/** Signed out: this browser keeps no feed's connect code. */
export function forgetFeeds(): void {
  try {
    const storage = globalThis.localStorage;
    const all = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    for (const k of all) if (k?.startsWith(KEPT)) storage.removeItem(k);
  } catch {
    // No storage: nothing was kept.
  }
}

/**
 * The feed's page: answers the app's page in `popup` with `offer`, until
 * `signal` aborts. `onDone` hears how many of its chats or boards connected.
 */
export function offerFeed(
  popup: Peer,
  origins: readonly string[],
  offer: FeedOffer,
  onDone: (connected: number) => void,
  signal: AbortSignal,
  win?: Win,
): void {
  offerTo(KIND, popup, origins, offer, (d) => onDone(typeof d.connected === "number" ? d.connected : 0), signal, win);
}

/** An offer the app's page got, and how to say it was taken. */
export interface AskedFeed {
  offer: FeedOffer;
  done: (connected: number) => void;
}

/**
 * The app's page: the feed its opener offers, or `null` when no page of
 * Hyperfeed's answers within `waitMs`.
 */
export async function askForFeed(opener: Peer, origins: readonly string[], waitMs?: number, win?: Win): Promise<AskedFeed | null> {
  const got = await askOpener(KIND, opener, origins, readFeedOffer, waitMs, win);
  return got && { offer: got.offer, done: (connected) => got.done({ connected }) };
}

/** The `sessionStorage` key {@link captureFeedConnect} sets: an app that clears storage at sign-in keeps it. */
export const FEED_CONNECT_KEY = "calimero:connect-feed";

/** Before anything renders: notes that the feed's page opened this one, and takes the mark off the address. */
export function captureFeedConnect(loc: Location = window.location, storage: Storage = sessionStorage): void {
  capturePageMark(CONNECT_HASH, FEED_CONNECT_KEY, loc, storage);
}

/** Whether this tab was opened to connect a feed, kept through a sign-in. */
export function feedConnectPending(storage: Pick<Storage, "getItem"> = sessionStorage): boolean {
  return pageMarked(FEED_CONNECT_KEY, storage);
}

export function dropFeedConnect(storage: Pick<Storage, "removeItem"> = sessionStorage): void {
  dropPageMark(FEED_CONNECT_KEY, storage);
}

// ── the app's side, over all of the person's instances ──────────────────────

/** One of the app's instances the person has: a channel, a board. */
export interface FeedSource {
  appId: string;
  name: string;
}

/** A link as an app's `myFeed` answers it. */
export interface MyFeedLink {
  feed: string;
  code: string;
  /** Milliseconds since the epoch, as a decimal string. */
  until: string;
}

/** An app's own methods, on one instance. */
export interface FeedMethods {
  myFeed(app: string): Promise<MyFeedLink | null>;
  connectFeed(app: string, args: { feed: string; code: string; name: string; team: string | null }): Promise<unknown>;
  disconnectFeed(app: string): Promise<unknown>;
}

/** The feed methods of an app's generated client, for one instance. */
export interface FeedClient {
  myFeed(): Promise<MyFeedLink | null>;
  connectFeed(args: { feed: string; code: string; name: string; team: string | null }): Promise<unknown>;
  disconnectFeed(): Promise<unknown>;
}

/**
 * {@link FeedMethods} over an app's generated client. `after` runs after each
 * call (the session's `after`); leave it out for a client that runs it itself.
 */
export function feedMethods(instance: (app: string) => FeedClient, after: () => void = () => {}): FeedMethods {
  return {
    myFeed: (app) => instance(app).myFeed().finally(after),
    connectFeed: (app, args) => instance(app).connectFeed(args).finally(after),
    disconnectFeed: (app) => instance(app).disconnectFeed().finally(after),
  };
}

/** Links with less left than this are renewed when the app opens. */
const RENEW_BELOW_MS = 15 * 24 * 60 * 60 * 1_000;
const AT_ONCE = 5;

async function each<T, R>(all: readonly T[], run: (one: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = [];
  for (let i = 0; i < all.length; i += AT_ONCE) {
    out.push(...(await Promise.allSettled(all.slice(i, i + AT_ONCE).map(run))));
  }
  return out;
}

/** What {@link connectAll} did. */
export interface Connected {
  connected: number;
  /** The first refusal, when some did not connect. */
  error: unknown;
}

/**
 * Connects every one of `sources` to the feed. Each is told which team gives
 * the person access, so its alerts stop when they are taken off that team.
 */
export async function connectAll(
  client: ClientRoutes<{ apps: "get" }>,
  methods: FeedMethods,
  sources: readonly FeedSource[],
  link: { feed: string; code: string },
): Promise<Connected> {
  const done = await each(sources, async ({ appId, name }) => {
    const team = grantedTeam(grantsOf((await client.apps.get({ app: appId })) as Parameters<typeof grantsOf>[0]));
    await methods.connectFeed(appId, { feed: link.feed, code: link.code, name, team });
  });
  const failed = done.find((d) => d.status === "rejected");
  return { connected: done.filter((d) => d.status === "fulfilled").length, error: failed ? failed.reason : null };
}

/** The link the most of `sources` share, or `null` when none has one. */
export async function currentFeed(methods: FeedMethods, sources: readonly FeedSource[]): Promise<MyFeedLink | null> {
  const links = await each(sources, (s) => methods.myFeed(s.appId));
  return newest(links.map((l) => (l.status === "fulfilled" ? l.value : null)));
}

function newest(links: readonly (MyFeedLink | null)[]): MyFeedLink | null {
  return links.reduce<MyFeedLink | null>((a, b) => (b && (!a || Number(b.until) > Number(a.until)) ? b : a), null);
}

/** Stops alerts from every one of `sources`. Throws the first refusal, once all were asked. */
export async function disconnectAll(methods: FeedMethods, sources: readonly FeedSource[]): Promise<void> {
  const failed = (await each(sources, (s) => methods.disconnectFeed(s.appId))).find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
}

/**
 * Connects what the person has in `org` (`sources`, all of it) to their feed,
 * and renews links that lapse soon. The feed is the one Hyperfeed named
 * ({@link keepFeed}): once, whatever the instances were connected to; after
 * that the link they share, so a new channel or DM joins the others and an old
 * browser never brings back a feed they replaced or turned off. Nothing when
 * there is none. Best effort: how many it connected. One at a time for an
 * organization, so a page that asks twice at once connects each instance once.
 */
export function syncFeed(...args: Parameters<typeof syncOnce>): Promise<number> {
  const { org } = args[3];
  const run = (syncing.get(org) ?? Promise.resolve(0)).catch(() => 0).then(() => syncOnce(...args));
  syncing.set(org, run);
  return run;
}

const syncing = new Map<string, Promise<number>>();

async function syncOnce(
  client: ClientRoutes<{ apps: "get" }>,
  methods: FeedMethods,
  sources: readonly FeedSource[],
  { org, account, now = Date.now(), storage = local() }: { org: string; account: string | undefined; now?: number; storage?: KeyValueStorage | null },
): Promise<number> {
  if (sources.length === 0) return 0;
  const kept = read(org, account, storage);
  const links = await each(sources, (s) => methods.myFeed(s.appId));
  const shared = newest(links.map((l) => (l.status === "fulfilled" ? l.value : null)));
  if (kept?.applied && !shared && links.every((l) => l.status === "fulfilled")) {
    forgetFeed(org, storage);
    return 0;
  }
  const named = kept && !kept.applied ? kept : null;
  const link = named ?? shared;
  if (!link) return 0;
  const due = sources.filter((_, i) => {
    const l = links[i];
    if (l?.status !== "fulfilled") return false;
    const has = l.value;
    if (!has || Number(has.until) - now < RENEW_BELOW_MS) return true;
    return named !== null && (has.feed !== named.feed || has.code !== named.code);
  });
  const { connected, error } = await connectAll(client, methods, due, link);
  if (named && error === null) write({ ...named, applied: true }, storage);
  return connected;
}
