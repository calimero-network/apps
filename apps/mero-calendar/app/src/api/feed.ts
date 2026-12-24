/**
 * This app"s side of the person"s Hyperfeed feed: which calendars they have, and
 * the contract"s own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import { useMemo } from "react";
import type { FeedMethods, FeedSource } from "@calimero-apps/connect";

import { MeroCalendarClient } from "../generated/client";
import { useSignedIn } from "./sessionContext";
import { listCalendars } from "./teams";

export function useFeedApp() {
  const { client, source, after } = useSignedIn();
  return useMemo(() => {
    const calendar = (app: string) => new MeroCalendarClient(client, app);
    const methods: FeedMethods = {
      myFeed: (app) => calendar(app).myFeed().finally(after),
      connectFeed: (app, args) => calendar(app).connectFeed(args).finally(after),
      disconnectFeed: (app) => calendar(app).disconnectFeed().finally(after),
    };
    const sources = async (org: string): Promise<FeedSource[]> =>
      (await listCalendars(client, source, org)).map(({ contextId, name }) => ({ appId: contextId, name }));
    return { client, methods, sources };
  }, [client, source, after]);
}

export type FeedApp = ReturnType<typeof useFeedApp>;
