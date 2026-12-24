/**
 * This app's side of the person's Hyperfeed feed: the workspaces they are on
 * the team of, and the contract's own methods for it. The contract sends the
 * alerts (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import { useMemo } from "react";
import type { FeedMethods, FeedSource } from "@calimero-apps/connect";

import { formsClient } from "./formsApi";
import { listWorkspaces } from "./lib/orgs";
import { useSignedIn } from "./sessionContext";

export function useFeedApp() {
  const { client, source, after } = useSignedIn();
  return useMemo(() => {
    const workspace = (app: string) => formsClient(client, app, after);
    const methods: FeedMethods = {
      myFeed: (app) => workspace(app).myFeed(),
      connectFeed: (app, args) => workspace(app).connectFeed(args),
      disconnectFeed: (app) => workspace(app).disconnectFeed(),
    };
    // Only the team reads responses, so only the team hears of them.
    const sources = async (org: string): Promise<FeedSource[]> => {
      const all = (await listWorkspaces(client, source)).filter((w) => w.org === org);
      const mine = await Promise.all(all.map((w) => workspace(w.appId).amITeam().catch(() => false)));
      return all.filter((_, i) => mine[i]).map((w) => ({ appId: w.appId, name: w.name || "Forms" }));
    };
    return { client, methods, sources };
  }, [client, source, after]);
}

export type FeedApp = ReturnType<typeof useFeedApp>;
