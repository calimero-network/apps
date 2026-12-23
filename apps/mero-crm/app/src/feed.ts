/**
 * This app's side of the person's Hyperfeed feed: which pipelines they have, and
 * the contract's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import { useMemo } from 'react';
import type { FeedMethods, FeedSource } from '@calimero-apps/connect';

import { MeroCrmClient } from './generated/client';
import { useSignedIn } from './sessionContext';
import { listPipelines } from './workspaces';

export function useFeedApp() {
  const { client, source, after } = useSignedIn();
  return useMemo(() => {
    const pipeline = (app: string) => new MeroCrmClient(client, app);
    const methods: FeedMethods = {
      myFeed: (app) => pipeline(app).myFeed().finally(after),
      connectFeed: (app, args) => pipeline(app).connectFeed(args).finally(after),
      disconnectFeed: (app) => pipeline(app).disconnectFeed().finally(after),
    };
    const sources = async (org: string): Promise<FeedSource[]> =>
      (await listPipelines(client, source, org)).map(({ contextId, name }) => ({ appId: contextId, name }));
    return { client, methods, sources };
  }, [client, source, after]);
}

export type FeedApp = ReturnType<typeof useFeedApp>;
