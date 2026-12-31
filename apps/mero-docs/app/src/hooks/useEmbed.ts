// What one embed shows now, read again each time the other app sends it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMero } from '@/calimero/react';
import { parseContractError } from '@/lib/contractError';
import { MeroDocsClient } from '@/lib/docsApi';
import type { EmbedView } from '@/generated/client';
import { changesEmbed } from '@/lib/rich/events';
import { sniffImageType } from '@/lib/images';
import { useContextEvents } from './useContextEvents';

export type Embed =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'failed' }
  | { status: 'ready'; view: EmbedView };

export function useEmbed(id: string, contextId: string | null): { embed: Embed; retry: () => void } {
  const { client } = useMero();
  const docs = useMemo(() => (client && contextId ? new MeroDocsClient(client, contextId) : null), [client, contextId]);
  const [embed, setEmbed] = useState<Embed>({ status: 'loading' });
  const asked = useRef(0);

  const read = useCallback(() => {
    if (!docs) return;
    const mine = ++asked.current; // an older answer must not replace a newer one
    docs.embed({ id }).then(
      (view) => mine === asked.current && setEmbed({ status: 'ready', view }),
      (cause: unknown) => {
        if (mine !== asked.current) return;
        const missing = parseContractError(cause)?.kind === 'NotFound';
        setEmbed((prev) => (missing ? { status: 'missing' } : prev.status === 'ready' ? prev : { status: 'failed' }));
      },
    );
  }, [docs, id]);
  useEffect(() => {
    setEmbed({ status: 'loading' });
    read();
    const count = asked;
    return () => {
      count.current++;
    };
  }, [read]);

  useContextEvents(
    contextId ? [contextId] : [],
    (_app, event) => {
      if (!event || changesEmbed(event.data, id)) read();
    },
    { strict: true },
  );
  return { embed, retry: read };
}

/** An object URL of the picture `file` an embed holds; the last one stays up until the next is read. */
export function useEmbedPicture(id: string, file: string | null, contextId: string | null): string | null {
  const { admin } = useMero();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!admin || !contextId || !file) return;
    let live = true;
    admin.getEmbedPicture(id, { contextId }).then(
      (bytes) => {
        if (!live || sniffImageType(new Uint8Array(bytes)) !== 'image/png') return;
        setUrl(URL.createObjectURL(new Blob([bytes], { type: 'image/png' })));
      },
      (cause: unknown) => console.warn('[embeds] picture not read', cause),
    );
    return () => {
      live = false;
    };
  }, [admin, id, file, contextId]);
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  return file ? url : null;
}
