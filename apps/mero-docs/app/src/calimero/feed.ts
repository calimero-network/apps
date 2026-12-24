/**
 * This app's side of the person's Hyperfeed feed: which folders they have, and
 * the contract's own methods for it. The contract sends the alerts
 * (`logic/src/lib.rs`, `connect_feed`); the pages meet once to connect
 * (`FeedConnect` in `@calimero-apps/passkey`).
 */
import { useMemo } from 'react';
import type { FeedMethods, FeedSource } from '@calimero-apps/connect';

import { MeroDocsClient } from '@/generated/client';
import { loadCoreFolders } from '@/lib/coreFolders';
import { folderLabel } from '@/lib/folderLabel';
import { teamMembers, type OrgAdmin } from './orgs';
import { useLive } from './react';
import { useSession } from './session';

/**
 * The folders of `org` that can be connected: not the workspace's registry,
 * which holds no documents, nor a folder this account only sees or only reads,
 * where the node takes no write from it.
 */
export async function feedSources(admin: Pick<OrgAdmin, 'org'>, org: string, self: string): Promise<FeedSource[]> {
  const folders = await loadCoreFolders(admin, org);
  const view = await admin.org(org);
  return folders.flatMap((f) => {
    const role = teamMembers(view, f.id).get(self);
    return f.context_id && role && role !== 'ReadOnly' ? [{ appId: f.context_id, name: folderLabel(f.alias) }] : [];
  });
}

/** `null` while nobody is signed in. */
export function useFeedApp() {
  const live = useLive();
  const { sync } = useSession();
  return useMemo(() => {
    if (!live) return null;
    const { client, admin, accountId } = live;
    const folder = (app: string) => new MeroDocsClient(client, app);
    const methods: FeedMethods = {
      myFeed: (app) => folder(app).myFeed().finally(sync),
      connectFeed: (app, args) => folder(app).connectFeed(args).finally(sync),
      disconnectFeed: (app) => folder(app).disconnectFeed().finally(sync),
    };
    return { client, methods, sources: (org: string) => feedSources(admin, org, accountId) };
  }, [live, sync]);
}
