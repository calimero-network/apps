import { useCallback, useMemo } from 'react';
import { useSignedIn } from '../sessionContext';
import { toCardDetail, toWireMillis, type CardDetail } from '../board';
import { useBoardClient } from './useBoardClient';
import { useLiveRead, type LiveRead } from './useLiveRead';
import { rankAfter } from '../utils/rank';

export interface UseCardReturn extends Omit<LiveRead<CardDetail>, 'data' | 'patch'> {
  detail: CardDetail | null;
  setTitle: (title: string) => Promise<void>;
  setDescription: (description: string) => Promise<void>;
  setAssignee: (assignee: string | null) => Promise<void>;
  setDue: (dueAt: number | null) => Promise<void>;
  setArchived: (archived: boolean) => Promise<void>;
  addLabel: (label: string) => Promise<void>;
  removeLabel: (label: string) => Promise<void>;
  addChecklistItem: (text: string) => Promise<void>;
  setItemText: (itemId: string, text: string) => Promise<void>;
  setItemDone: (itemId: string, done: boolean) => Promise<void>;
  moveItem: (itemId: string, rank: string) => Promise<void>;
  removeItem: (itemId: string) => Promise<void>;
  addComment: (body: string) => Promise<void>;
  editComment: (commentId: string, body: string) => Promise<void>;
  deleteComment: (commentId: string) => Promise<void>;
  deleteCard: () => Promise<void>;
}

/** One card of the folder `appId` (an app instance), with its checklist and comments. */
export function useCard(appId: string | null, cardId: string | null): UseCardReturn {
  const { client: calimero } = useSignedIn();
  const client = useBoardClient(appId);
  const read = useMemo(
    () => (client && cardId ? () => client.getCard({ cardId }).then(toCardDetail) : null),
    [client, cardId],
  );
  const live = useLiveRead<CardDetail>(calimero, appId, read);
  const { refresh: refreshLive } = live;
  const detail = live.data;
  const id = cardId ?? '';
  const after = useCallback(async (p: Promise<unknown>) => { await p; await refreshLive(); }, [refreshLive]);

  const addChecklistItem = useCallback(async (text: string) => {
    if (!client) return;
    const items = detail?.checklist ?? [];
    const rank = rankAfter(items.length ? items[items.length - 1].rank : null);
    await after(client.addChecklistItem({ cardId: id, text, rank }));
  }, [client, detail, id, after]);

  return {
    detail,
    loading: live.loading,
    error: live.error,
    refresh: live.refresh,
    setTitle: useCallback((title: string) => after(client!.setCardTitle({ cardId: id, title })), [client, id, after]),
    setDescription: useCallback((description: string) => after(client!.setCardDescription({ cardId: id, description })), [client, id, after]),
    setAssignee: useCallback((assignee: string | null) => after(client!.setCardAssignee({ cardId: id, assignee })), [client, id, after]),
    setDue: useCallback((dueAt: number | null) => after(client!.setCardDue({ cardId: id, dueAt: toWireMillis(dueAt) })), [client, id, after]),
    setArchived: useCallback((archived: boolean) => after(client!.setCardArchived({ cardId: id, archived })), [client, id, after]),
    addLabel: useCallback((label: string) => after(client!.addLabel({ cardId: id, label })), [client, id, after]),
    removeLabel: useCallback((label: string) => after(client!.removeLabel({ cardId: id, label })), [client, id, after]),
    addChecklistItem,
    setItemText: useCallback((itemId: string, text: string) => after(client!.setChecklistItemText({ itemId, text })), [client, after]),
    setItemDone: useCallback((itemId: string, done: boolean) => after(client!.setChecklistItemDone({ itemId, done })), [client, after]),
    moveItem: useCallback((itemId: string, rank: string) => after(client!.moveChecklistItem({ itemId, rank })), [client, after]),
    removeItem: useCallback((itemId: string) => after(client!.removeChecklistItem({ itemId })), [client, after]),
    addComment: useCallback((body: string) => after(client!.addComment({ cardId: id, body })), [client, id, after]),
    editComment: useCallback((commentId: string, body: string) => after(client!.editComment({ commentId, body })), [client, after]),
    deleteComment: useCallback((commentId: string) => after(client!.deleteComment({ commentId })), [client, after]),
    deleteCard: useCallback(() => client!.deleteCard({ cardId: id }).then(() => undefined), [client, id]),
  };
}
