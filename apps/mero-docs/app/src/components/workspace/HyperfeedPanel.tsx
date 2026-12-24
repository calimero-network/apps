// Disconnects this workspace's folders from your Hyperfeed feed; nothing where
// none is connected, since connecting starts in Hyperfeed.

import { FeedSetting } from '@calimero-apps/passkey';
import { useFeedApp } from '@/calimero/feed';

export function HyperfeedPanel({ org }: { org: string | null }) {
  const feedApp = useFeedApp();
  return feedApp && <FeedSetting appName="Docs" org={org} sources={feedApp.sources} methods={feedApp.methods} />;
}
