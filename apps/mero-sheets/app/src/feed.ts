/**
 * This app's side of the person's Hyperfeed feed: which spreadsheets they have,
 * and the contract's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import { useMemo } from 'react';
import type { FeedMethods, FeedSource } from '@calimero-apps/connect';

import { MeroSheetsClient } from './generated/client';
import { listInstances, spreadsheetsIn } from './lib/workspaces';
import { useSignedIn } from './sessionContext';

export function useFeedApp() {
  const { client, source, after } = useSignedIn();
  return useMemo(() => {
    const workbook = (app: string) => new MeroSheetsClient(client, app);
    const methods: FeedMethods = {
      myFeed: (app) => workbook(app).myFeed().finally(after),
      connectFeed: (app, args) => workbook(app).connectFeed(args).finally(after),
      disconnectFeed: (app) => workbook(app).disconnectFeed().finally(after),
    };
    const sources = async (org: string): Promise<FeedSource[]> =>
      spreadsheetsIn(await listInstances(client, source), org).map(({ contextId, name }) => ({ appId: contextId, name }));
    return { client, methods, sources };
  }, [client, source, after]);
}
