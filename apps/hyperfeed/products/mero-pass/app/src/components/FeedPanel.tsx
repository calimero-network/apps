import { FeedSetting, useFeedSync } from '@calimero-apps/passkey';

import { useFeedApp } from '../lib/feed';

/** Keeps a team's vaults on your feed, new ones too, and stops it. Nothing where no feed is connected. */
export default function FeedPanel({ org }: { org: string }) {
  const feed = useFeedApp();
  useFeedSync(feed, org);
  if (!feed) return null;
  return (
    <FeedSetting
      appName="Pass"
      org={org}
      sources={feed.sources}
      methods={feed.methods}
    />
  );
}
