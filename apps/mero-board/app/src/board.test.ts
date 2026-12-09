import { describe, expect, it, vi } from 'vitest';

import { MeroBoardClient } from './generated/client';
import { toBoardDetail, toBoards, toCardDetail, toWireMillis } from './board';
import { withRoutes } from '@calimero-apps/connect/testing';

const WIRE_BOARD = { id: 'board-1-aa', name: 'Launch', archived: false, rank: 'i', createdBy: 'acct-a', createdAt: '1700000000000' };
const WIRE_LIST = { id: 'list-1-aa', boardId: 'board-1-aa', name: 'Todo', rank: 'i' };
const WIRE_CARD = {
  id: 'card-1-aa',
  boardId: 'board-1-aa',
  listId: 'list-1-aa',
  title: 'Write',
  description: 'd',
  assignee: 'acct-b',
  dueAt: '1767225600000',
  archived: false,
  rank: 'n',
  labels: ['marketing'],
  checklistDone: '1',
  checklistTotal: '2',
  createdBy: 'acct-a',
  createdAt: '1700000000001',
};

describe('the board through the generated client', () => {
  it('turns the wire shapes into the views the screens render', async () => {
    const view = vi.fn(async (_app: string, method: string) => ({
      index: 2,
      result:
        method === 'getBoard'
          ? { board: WIRE_BOARD, lists: [WIRE_LIST], cards: [WIRE_CARD] }
          : method === 'getCard'
            ? {
                card: { ...WIRE_CARD, dueAt: null },
                checklist: [{ id: 'item-1', cardId: 'card-1-aa', text: 'Outline', done: true, rank: 'i' }],
                comments: [{ id: 'c1', cardId: 'card-1-aa', author: 'acct-b', body: 'hi', createdAt: '5', editedAt: null }],
              }
            : [WIRE_BOARD],
    }));
    const t = new MeroBoardClient(withRoutes({ call: vi.fn(), view }), 'app-1');

    expect(toBoards(await t.listBoards({ includeArchived: false }))).toEqual([
      { id: 'board-1-aa', name: 'Launch', archived: false, rank: 'i', created_by: 'acct-a', created_at: 1700000000000 },
    ]);

    const board = toBoardDetail(await t.getBoard({ boardId: 'board-1-aa' }));
    expect(board.lists).toEqual([{ id: 'list-1-aa', board_id: 'board-1-aa', name: 'Todo', rank: 'i' }]);
    expect(board.cards[0]).toMatchObject({
      list_id: 'list-1-aa',
      due_at: 1767225600000,
      checklist_done: 1,
      checklist_total: 2,
      created_by: 'acct-a',
      created_at: 1700000000001,
    });

    const card = toCardDetail(await t.getCard({ cardId: 'card-1-aa' }));
    expect(card.card.due_at).toBeNull();
    expect(card.checklist).toEqual([{ id: 'item-1', card_id: 'card-1-aa', text: 'Outline', done: true, rank: 'i' }]);
    expect(card.comments).toEqual([
      { id: 'c1', card_id: 'card-1-aa', author: 'acct-b', body: 'hi', created_at: 5, edited_at: null },
    ]);
    expect(view).toHaveBeenCalledWith('app-1', 'getCard', { cardId: 'card-1-aa' });
  });

  it('sends a due date as the decimal string the contract reads', () => {
    expect(toWireMillis(1767225600000)).toBe('1767225600000');
    expect(toWireMillis(null)).toBeNull();
  });
});
