// The addresses of the apps a document can show, looked up ahead of the click:
// a browser opens a window only from the click itself.

import { useEffect, useState } from 'react';
import { findPage } from '@calimero-apps/connect';
import { useMero } from '@/calimero/react';
import { EMBED_KINDS, EMBED_PACKAGES, devPages, type EmbedKind } from '@/lib/embeds';

export type EmbedPages = Partial<Record<EmbedKind, string>>;

/** The pages of the apps this cluster has, by what they show; empty until known. */
export function useEmbedPages(): EmbedPages {
  const { client, session } = useMero();
  const target = session.status === 'signed-in' ? session.target : null;
  const [pages, setPages] = useState<EmbedPages>({});
  useEffect(() => {
    if (!client || !target) return;
    let live = true;
    EMBED_KINDS.forEach((kind) => {
      findPage(client, target, EMBED_PACKAGES[kind], devPages()).then(
        (url) => live && url && setPages((prev) => ({ ...prev, [kind]: url })),
        () => {}, // not found: the app is not offered
      );
    });
    return () => {
      live = false;
    };
  }, [client, target]);
  return pages;
}
