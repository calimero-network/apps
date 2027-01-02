// The / menu's Spreadsheet and Design board. Each opens the other app's page,
// where the person picks what to show; the block goes in when that page answers.
// A page closed with nothing picked leaves the document alone.

import { useEffect, useMemo, useRef } from 'react';
import { EMBED_HASH, appOrigins, offerEmbed } from '@calimero-apps/connect';
import { toast } from 'sonner';
import { useMero } from '@/calimero/react';
import type { DriveEditor } from '@/components/editor/blocknote/schema';
import type { PickEmbed } from '@/components/editor/blocknote/slashMenu';
import type { MeroDocsClient } from '@/lib/docsApi';
import { EMBED_APPS, EMBED_KINDS, EMBED_PACKAGES, devPages } from '@/lib/embeds';
import { placeBlock, resumeTypingAfter } from './useAddFiles';
import type { EmbedPages } from './useEmbedPages';

const CLOSED_CHECK_MS = 1_000;

interface Input {
  editor: DriveEditor | null;
  client: Pick<MeroDocsClient, 'newEmbed'> | null;
  /** The folder's docs instance. */
  docs: string | null;
  org: string | null;
  title: string;
  pages: EmbedPages;
}

/** What picks something of another app for the document; undefined while it can't. */
export function usePickEmbed({ editor, client, docs, org, title, pages }: Input): PickEmbed | undefined {
  const { session } = useMero();
  const target = session.status === 'signed-in' ? session.target : null;
  const open = useRef<AbortController | null>(null);
  const named = useRef(title);
  named.current = title;
  useEffect(() => () => open.current?.abort(), [docs]);

  return useMemo(() => {
    const kinds = EMBED_KINDS.filter((kind) => pages[kind]);
    if (!editor || !client || !docs || !org || kinds.length === 0) return undefined;
    return {
      kinds,
      pick: (kind) => {
        const near = editor.getTextCursorPosition().block.id;
        const popup = window.open(`${pages[kind]}${EMBED_HASH}`, '_blank');
        if (!popup) {
          toast.error(`Your browser blocked ${EMBED_APPS[kind]}. Allow pop-ups for this page and try again.`);
          return;
        }
        open.current?.abort();
        const ended = new AbortController();
        open.current = ended;
        const closed = setInterval(() => popup.closed && ended.abort(), CLOSED_CHECK_MS);
        ended.signal.addEventListener('abort', () => clearInterval(closed), { once: true });

        client.newEmbed({ source: null }).then(
          (embed) => {
            const origins = appOrigins(EMBED_PACKAGES[kind], window.location.href, target, devPages());
            const place = { docs, embed, org, document: named.current };
            offerEmbed(
              popup,
              origins,
              place,
              (answer) => {
                if ('failed' in answer) return; // only for a place this page named
                ended.abort();
                resumeTypingAfter(editor, placeBlock(editor, near, { type: 'embed', props: { embed } }));
              },
              ended.signal,
            );
          },
          (cause: unknown) => {
            console.warn('[embeds] no place for one', cause);
            ended.abort();
            popup.close();
            toast.error(`Couldn't add from ${EMBED_APPS[kind]}`, { description: 'Check your connection and try again.' });
          },
        );
      },
    };
  }, [editor, client, docs, org, target, pages]);
}
