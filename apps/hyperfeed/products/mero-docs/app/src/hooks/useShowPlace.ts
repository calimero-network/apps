// Showing a sheet or a board from its address, for one document or folder.

import { useMemo } from 'react';
import { toast } from 'sonner';
import { useMero } from '@/calimero/react';
import type { MeroDocsClient } from '@/lib/docsApi';
import { findPlace, showPlace, type FoundPlace, type Spot } from '@/lib/showPlace';

export interface ShowPlace {
  find: (text: string) => FoundPlace | null;
  /**
   * Shows it, in `embed` or in a new one; answers the embed's id. Only from a
   * paste or a click. For an embed that is there already, the other app asks
   * first: its address may be someone else's. `still` says whether it is still wanted once it is there.
   */
  show: (found: FoundPlace, options?: { embed?: string; still?: (embed: string) => boolean }) => Promise<string>;
}

interface Input extends Pick<Spot, 'title'> {
  client: Pick<MeroDocsClient, 'newEmbed'> | null;
  /** The folder's docs instance. */
  docs: string | null;
  org: string | null;
  /** What everyone who can open it sees it in. */
  where: 'document' | 'folder';
}

/** Undefined while it can't: not connected to the folder. */
export function useShowPlace({ client, docs, org, title, where }: Input): ShowPlace | undefined {
  const { session } = useMero();
  const target = session.status === 'signed-in' ? session.target : null;
  return useMemo(() => {
    if (!client || !docs || !org) return undefined;
    return {
      find: (text) => findPlace(text, target),
      show: (found, { embed, still = () => true } = {}) =>
        showPlace(
          found,
          { docs, org, title, ask: embed !== undefined },
          target,
          () => (embed ? Promise.resolve(embed) : client.newEmbed({ source: found.place.app })),
          (name, shown) => {
            if (!still(shown)) return;
            toast(`${name} is shown live`, { description: `Everyone who can open this ${where} sees it.` });
          },
        ),
    };
  }, [client, docs, org, title, target, where]);
}
