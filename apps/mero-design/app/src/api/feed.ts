/**
 * This app's side of the person's Hyperfeed feed: which boards they have, and the
 * contract's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import type { FeedMethods, FeedSource } from "@calimero-apps/connect";

import { boardName, design, listBoards } from "./rpc";

/** Constants, so the hooks that take them do not start over on a render. */
export const feedMethods: FeedMethods = {
  myFeed: (app) => design(app).myFeed(),
  connectFeed: (app, args) => design(app).connectFeed(args),
  disconnectFeed: (app) => design(app).disconnectFeed(),
};

/** A team's boards, each by the name its owner gave it. */
export const feedSources = async (org: string): Promise<FeedSource[]> =>
  Promise.all(
    (await listBoards(org)).map(async ({ contextId, name }) => ({
      appId: contextId,
      name: (await boardName(contextId).catch(() => "")) || name,
    })),
  );
