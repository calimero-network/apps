/**
 * This app's side of the person's Hyperfeed feed: which spreadsheets they have,
 * and the contract's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import { useMemo } from 'react';
import { feedMethods, type FeedSource } from '@calimero-apps/connect';

import { MeroSheetsClient } from './generated/client';
import { listInstances, spreadsheetsIn } from './lib/workspaces';
import { useSignedIn } from './sessionContext';

export function useFeedApp() {
  const { client, source, after } = useSignedIn();
  return useMemo(() => {
    const methods = feedMethods((app) => new MeroSheetsClient(client, app), after);
    const sources = async (org: string): Promise<FeedSource[]> =>
      spreadsheetsIn(await listInstances(client, source), org).map(({ contextId, name }) => ({ appId: contextId, name }));
    return { client, methods, sources };
  }, [client, source, after]);
}
