/**
 * Chat's side of the person's Hyperfeed feed: which channels they have, and
 * Chat's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, "your Hyperfeed feed"); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import type { FeedMethods, FeedSource } from "@calimero-apps/connect";

import { MeroChatClient } from "../generated/client";
import { getClient } from "./calimero";
import { listChannels, run } from "./platform";

const chat = (app: string) => new MeroChatClient(getClient(), app);

export const feedMethods: FeedMethods = {
  myFeed: (app) => run(() => chat(app).myFeed()),
  // A channel knows its own name; the contract takes none.
  connectFeed: (app, { feed, code, team }) => run(() => chat(app).connectFeed({ feed, code, team })),
  disconnectFeed: (app) => run(() => chat(app).disconnectFeed()),
};

export async function feedSources(org: string): Promise<FeedSource[]> {
  return (await listChannels(org)).map(({ appId, name }) => ({ appId, name }));
}
