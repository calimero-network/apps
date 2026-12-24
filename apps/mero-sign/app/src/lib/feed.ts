/**
 * This app's side of the person's Hyperfeed feed: which agreements they have, and
 * the contract's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import type { FeedMethods, FeedSource } from '@calimero-apps/connect';

import { MeroSignClient } from '../generated/client';
import type { SignedIn } from '../sessionContext';
import { displayName, listInstances } from './agreements';

export function feedApp({ client, source, after }: SignedIn) {
  const agreement = (app: string) => new MeroSignClient(client, app, { after });
  const methods: FeedMethods = {
    myFeed: (app) => agreement(app).myFeed(),
    connectFeed: (app, args) => agreement(app).connectFeed(args),
    disconnectFeed: (app) => agreement(app).disconnectFeed(),
  };
  // The private signature library is in no workspace, so it is never one of these.
  const sources = async (org: string): Promise<FeedSource[]> =>
    (await listInstances(client, source))
      .filter((a) => a.org === org)
      .map((a) => ({ appId: a.appId, name: displayName([a.name], a.appId, 'Agreement') }));
  return { client, methods, sources };
}
