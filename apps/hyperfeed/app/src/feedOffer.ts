/**
 * Which feed an app Hyperfeed opens sends to: the one open here, so nobody
 * connects apps by hand (`feedLink` in `@calimero-apps/connect`).
 */
import type { FeedOffer } from "@calimero-apps/connect";
import type { CalimeroClient } from "@calimero-network/mero-js";
import { HyperfeedClient } from "./generated/client";

/** How long opening an app waits for this: without it the app opens all the same, and connects another time. */
const WAIT_MS = 4_000;

/** `feed`, for the app filed under `app`; `null` for one you turned off, and where it can't be read in time. */
export async function offerOf(client: CalimeroClient, feed: string, app: string): Promise<FeedOffer | null> {
  const account = client.session?.accountId;
  if (!account) return null;
  const read = async (): Promise<FeedOffer | null> => {
    const [{ org }, code] = await Promise.all([client.apps.get({ app: feed }), new HyperfeedClient(client, feed).autoConnectCode({ appKey: app })]);
    return org && code ? { feed, code, org, account } : null;
  };
  const late = new Promise<null>((done) => setTimeout(() => done(null), WAIT_MS));
  return Promise.race([read().catch(() => null), late]);
}
