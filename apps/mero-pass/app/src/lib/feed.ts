/**
 * This app's side of the person's Hyperfeed feed: which vaults they have in a
 * team, and the contract's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`), never anything about a secret; the
 * pages meet once to connect (`FeedConnect` in `@calimero-apps/passkey`).
 */
import { useMemo } from 'react';
import type { FeedMethods, FeedSource } from '@calimero-apps/connect';

import { useCalimero } from '../calimero';
import { MeroPassClient } from '../generated/client';
import { listInstances } from './vaults';

/** `null` while nobody is signed in. */
export function useFeedApp() {
  const { client, isAuthenticated, source, after } = useCalimero();
  return useMemo(() => {
    if (!client || !isAuthenticated) return null;
    const vault = (app: string) => new MeroPassClient(client, app, { after });
    const methods: FeedMethods = {
      myFeed: (app) => vault(app).myFeed(),
      connectFeed: (app, args) => vault(app).connectFeed(args),
      disconnectFeed: (app) => vault(app).disconnectFeed(),
    };
    const sources = async (org: string): Promise<FeedSource[]> =>
      (await listInstances({ client, source }))
        .filter((a) => a.org === org)
        .map((a) => ({ appId: a.appId, name: a.name || 'Vault' }));
    return { client, methods, sources };
  }, [client, isAuthenticated, source, after]);
}
