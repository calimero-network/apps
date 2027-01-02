/**
 * This app's side of the person's Hyperfeed feed: which agreements they have, and
 * the contract's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import { feedMethods, type FeedSource } from '@calimero-apps/connect';

import { MeroSignClient } from '../generated/client';
import type { SignedIn } from '../sessionContext';
import { agreementInstances, displayName } from './agreements';

export function feedApp({ client, source, after }: SignedIn) {
  const methods = feedMethods((app) => new MeroSignClient(client, app, { after }));
  const sources = async (org: string): Promise<FeedSource[]> =>
    (await agreementInstances(client, source, org))
      .map((a) => ({ appId: a.appId, name: displayName([a.name], a.appId, 'Agreement') }));
  return { client, methods, sources };
}
