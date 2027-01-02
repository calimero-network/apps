// Who has each doc open right now, read from the same presence slices the
// editor publishes, so Home can say "Bob is here" without opening anything.

import { createContext, useContext, useMemo } from 'react';
import { useEphemeral } from '@/calimero/react';
import { presenceColour, type DocPresence } from '@/lib/rich/presence';
import { rowKey } from '@/lib/workspaceIndex/types';
import { useFreshPeers } from './useDocPresence';
import { usePersonName } from './usePersonName';

export type DocPeer = { id: string; name: string; colour: string };
export type PresenceByDoc = Map<string, DocPeer[]>; // keyed by rowKey

export const PresenceByDocContext = createContext<PresenceByDoc>(new Map());

/** Readers per doc across the workspace, yourself excluded. */
export function usePresenceByDoc(): PresenceByDoc {
  return useContext(PresenceByDocContext);
}

/** One folder's readers per doc. A slice is peer-written: its shape is checked, and who it is from is this page's to say. */
export function peersByDoc(
  folderId: string,
  peers: ReadonlyMap<string, unknown>,
  nameOf: (author: string) => string,
): PresenceByDoc {
  const out: PresenceByDoc = new Map();
  for (const [author, raw] of peers) {
    const slice = (raw ?? {}) as Partial<DocPresence>;
    if (typeof slice.docId !== 'string' || !slice.docId) continue;
    const key = rowKey(folderId, slice.docId);
    const peer = { id: author, name: nameOf(author), colour: presenceColour(author) };
    out.set(key, [...(out.get(key) ?? []), peer]);
  }
  return out;
}

/** The fresh readers in one folder's docs context; useEphemeral leaves this node out. */
export function useFolderPresence(
  folderId: string,
  contextId: string,
): PresenceByDoc {
  const { peers, ageOf } = useEphemeral<DocPresence>(contextId);
  const fresh = useFreshPeers(peers, ageOf);
  const nameOf = usePersonName();
  return useMemo(() => peersByDoc(folderId, fresh, nameOf), [folderId, fresh, nameOf]);
}
