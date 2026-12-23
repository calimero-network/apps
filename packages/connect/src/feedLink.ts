/**
 * Connecting an app to the person's Hyperfeed feed, in the browser.
 *
 * Two pages meet once. The feed's page opens the app's page with
 * {@link CONNECT_HASH}; the app's page asks its opener for the feed
 * ({@link askForFeed}) and the feed's page answers ({@link offerFeed}), as
 * `pageLink` has two pages meet: a link someone sends can open the app, but
 * never make it send a person's messages to a feed that is not theirs.
 *
 * After that the app's contract sends the alerts by itself
 * (`packages/feed-link`); {@link syncFeed} covers chats and boards the person
 * gets later, and links about to lapse.
 */
import { grantedTeam, grantsOf } from "./grants";
import { askOpener, capturePageMark, dropPageMark, offerTo, pageMarked, type Peer, type Win } from "./pageLink";
import type { ClientRoutes } from "./routes";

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
  /** The feed's name, to show. */
  name: string;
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
  const read = (d: Partial<Record<keyof FeedOffer, unknown>>): FeedOffer | null =>
    typeof d.feed === "string" && typeof d.code === "string" && typeof d.org === "string"
      ? { feed: d.feed, code: d.code, org: d.org, name: typeof d.name === "string" ? d.name : "" }
      : null;
  const got = await askOpener(KIND, opener, origins, read, waitMs, win);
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
 * When the app opens: connects the instances the person got since (a new
 * channel, a DM) to the feed the others use, and renews links that lapse
 * soon. Nothing when none is connected. Best effort: how many it connected.
 */
export async function syncFeed(
  client: ClientRoutes<{ apps: "get" }>,
  methods: FeedMethods,
  sources: readonly FeedSource[],
  now: number = Date.now(),
): Promise<number> {
  const links = await each(sources, (s) => methods.myFeed(s.appId));
  const link = newest(links.map((l) => (l.status === "fulfilled" ? l.value : null)));
  if (!link) return 0;
  const due = sources.filter((_, i) => {
    const l = links[i];
    return l?.status === "fulfilled" && (!l.value || Number(l.value.until) - now < RENEW_BELOW_MS);
  });
  return (await connectAll(client, methods, due, link)).connected;
}
