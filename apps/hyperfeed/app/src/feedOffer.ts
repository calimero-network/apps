/**
 * Which feed an app Hyperfeed opens sends to: the one open here, so nobody
 * connects apps by hand (`feedLink` in `@calimero-apps/connect`).
 */
import { grantsOf, type FeedOffer } from "@calimero-apps/connect";
import type { CalimeroClient } from "@calimero-network/mero-js";
import { HyperfeedClient } from "./generated/client";

/** Whether others can read the feed `app` is the record of: made by an earlier Hyperfeed, or shared since. A new one is on a team of yours alone. */
export function openToOthers(app: unknown): boolean {
  return grantsOf(app).some((g) => g.kind === "org" || g.kind === "anyone" || g.kind === "link");
}

/** How long opening an app waits for this: without it the app opens all the same, and connects another time. */
const WAIT_MS = 4_000;

/** `feed`, for the app filed under `app`; `null` for one you turned off, for a feed
 * others read (you are asked first, in Settings), and where it can't be read in time. */
export async function offerOf(client: CalimeroClient, feed: string, app: string): Promise<FeedOffer | null> {
  const account = client.session?.accountId;
  if (!account) return null;
  const read = async (): Promise<FeedOffer | null> => {
    const record = await client.apps.get({ app: feed });
    const { org } = record;
    if (!org || openToOthers(record)) return null;
    const code = await new HyperfeedClient(client, feed).autoConnectCode({ appKey: app });
    return code ? { feed, code, org, account } : null;
  };
  const late = new Promise<null>((done) => setTimeout(() => done(null), WAIT_MS));
  return Promise.race([read().catch(() => null), late]);
}
