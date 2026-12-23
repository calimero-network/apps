/**
 * This app's side of the person's Hyperfeed feed: which boards they have, and
 * the contract's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import { useMemo } from 'react';
import type { FeedMethods, FeedSource } from '@calimero-apps/connect';

import { MeroIssueTrackerClient } from './generated/client';
import { useSignedIn } from './sessionContext';
import { listProjects } from './workspaces';

export function useFeedApp() {
  const { client, source, after } = useSignedIn();
  return useMemo(() => {
    const board = (app: string) => new MeroIssueTrackerClient(client, app);
    const methods: FeedMethods = {
      myFeed: (app) => board(app).myFeed().finally(after),
      connectFeed: (app, args) => board(app).connectFeed(args).finally(after),
      disconnectFeed: (app) => board(app).disconnectFeed().finally(after),
    };
    const sources = async (org: string): Promise<FeedSource[]> =>
      (await listProjects(client, source, org)).map(({ contextId, name }) => ({ appId: contextId, name }));
    return { client, methods, sources };
  }, [client, source, after]);
}

export type FeedApp = ReturnType<typeof useFeedApp>;
