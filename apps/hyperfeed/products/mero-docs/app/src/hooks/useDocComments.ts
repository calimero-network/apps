// The open document's comments, oldest first, re-read on the folder's comment events.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SubscriptionEventData } from '@/calimero/react';
import { toComments, type CommentDto, type MeroDocsClient } from '@/lib/docsApi';
import { hasCommentChange } from '@/lib/rich/events';
import { useContextEvents } from './useContextEvents';

export interface DocComments {
  /** Null until a first read lands. */
  list: CommentDto[] | null;
  failed: boolean;
  retry: () => void;
  add: (body: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

const oldestFirst = (a: CommentDto, b: CommentDto) =>
  a.created_at - b.created_at || a.id.localeCompare(b.id);

export function useDocComments(
  client: MeroDocsClient | null,
  contextId: string | null,
  docId: string,
): DocComments {
  const [list, setList] = useState<CommentDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Only the newest read lands; a failed one keeps the comments already shown.
  const seq = useRef(0);
  const read = useCallback(async () => {
    const mine = ++seq.current;
    if (!client || !contextId) return;
    try {
      const rows = toComments(await client.listComments({ docId }));
      if (mine !== seq.current) return;
      setList(rows.sort(oldestFirst));
      setFailed(false);
    } catch (cause) {
      if (mine !== seq.current) return;
      console.warn('[useDocComments] read failed', cause);
      setFailed(true);
    }
  }, [client, contextId, docId]);

  useEffect(() => {
    setList(null);
    setFailed(false);
    void read();
  }, [read]);

  useContextEvents(
    contextId,
    useCallback(
      (_context?: string, event?: SubscriptionEventData) => {
        // No event: the stream came back, and nothing replays what it missed.
        if (!event || hasCommentChange(event.data)) void read();
      },
      [read],
    ),
    { strict: true },
  );

  const add = useCallback(
    async (body: string) => {
      if (!client) throw new Error('not connected');
      await client.addComment({ docId, body });
      await read();
    },
    [client, docId, read],
  );
  const remove = useCallback(
    async (id: string) => {
      if (!client) throw new Error('not connected');
      await client.deleteComment({ id });
      await read();
    },
    [client, read],
  );
  return { list, failed, retry: () => void read(), add, remove };
}
