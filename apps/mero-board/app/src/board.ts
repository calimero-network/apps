/**
 * The board's contract is called through `MeroBoardClient`, which
 * `meroctl app codegen` writes from logic/res/abi.json
 * (`src/generated/client.ts`), which types its records from the ABI; each
 * answer passes through the `fromWire*` / `to*` below into the shapes the
 * screens use.
 */

import type {
  Board as WireBoard,
  BoardDetail as WireBoardDetail,
  BoardList as WireList,
  CardDetail as WireCardDetail,
  CardView as WireCard,
  ChecklistItem as WireChecklistItem,
  Comment as WireComment,
} from './generated/client';

// ── what the views render ────────────────────────────────────────────────────
//
// The shapes the screens were written against (v1's generated client). The
// contract now answers camelCase with 64-bit integers as decimal strings;
// `fromWire*` below is the one place that difference is absorbed.

export interface BoardView {
  id: string;
  name: string;
  archived: boolean;
  rank: string;
  /** The creator's account id: only they may delete the board. */
  created_by: string;
  /** Unix milliseconds. */
  created_at: number;
}

export interface ListView {
  id: string;
  board_id: string;
  name: string;
  rank: string;
}

export interface CardView {
  id: string;
  board_id: string;
  list_id: string;
  title: string;
  description: string;
  assignee: string | null;
  /** Unix milliseconds. */
  due_at: number | null;
  archived: boolean;
  rank: string;
  labels: string[];
  checklist_done: number;
  checklist_total: number;
  /** The creator's account id: only they may delete the card. */
  created_by: string;
  created_at: number;
}

export interface ChecklistItemView {
  id: string;
  card_id: string;
  text: string;
  done: boolean;
  rank: string;
}

export interface CommentView {
  id: string;
  card_id: string;
  /** The writer's account id: only they may edit or delete it. */
  author: string;
  body: string;
  created_at: number;
  edited_at: number | null;
}

export interface BoardDetail {
  board: BoardView;
  /** Sorted by rank. */
  lists: ListView[];
  /** Every card of the board, archived ones included, sorted by rank. */
  cards: CardView[];
}

export interface CardDetail {
  card: CardView;
  checklist: ChecklistItemView[];
  comments: CommentView[];
}

// ── the wire: the generated client's types (camelCase, u64 as a decimal string) ──

/** A u64 as the wire carries it (a decimal string) as a number: milliseconds and counts fit. */
function int(value: string | number): number {
  return typeof value === 'number' ? value : Number(value);
}

/** Milliseconds as the wire carries them: a decimal string. */
export function toWireMillis(ms: number | null): string | null {
  return ms === null ? null : String(Math.trunc(ms));
}

export function fromWireBoard(w: WireBoard): BoardView {
  return {
    id: w.id,
    name: w.name,
    archived: w.archived,
    rank: w.rank,
    created_by: w.createdBy,
    created_at: int(w.createdAt),
  };
}

export function fromWireList(w: WireList): ListView {
  return { id: w.id, board_id: w.boardId, name: w.name, rank: w.rank };
}

export function fromWireCard(w: WireCard): CardView {
  return {
    id: w.id,
    board_id: w.boardId,
    list_id: w.listId,
    title: w.title,
    description: w.description,
    assignee: w.assignee,
    due_at: w.dueAt === null ? null : int(w.dueAt),
    archived: w.archived,
    rank: w.rank,
    labels: w.labels,
    checklist_done: int(w.checklistDone),
    checklist_total: int(w.checklistTotal),
    created_by: w.createdBy,
    created_at: int(w.createdAt),
  };
}

export function fromWireChecklistItem(w: WireChecklistItem): ChecklistItemView {
  return { id: w.id, card_id: w.cardId, text: w.text, done: w.done, rank: w.rank };
}

export function fromWireComment(w: WireComment): CommentView {
  return {
    id: w.id,
    card_id: w.cardId,
    author: w.author,
    body: w.body,
    created_at: int(w.createdAt),
    edited_at: w.editedAt === null ? null : int(w.editedAt),
  };
}

// ── answers, in the screens' shapes ──────────────────────────────────────────

/** `listBoards`'s answer. */
export const toBoards = (v: WireBoard[]): BoardView[] => v.map(fromWireBoard);

/** `getBoard`'s answer. */
export function toBoardDetail(d: WireBoardDetail): BoardDetail {
  return { board: fromWireBoard(d.board), lists: d.lists.map(fromWireList), cards: d.cards.map(fromWireCard) };
}

/** `getCard`'s answer. */
export function toCardDetail(d: WireCardDetail): CardDetail {
  return {
    card: fromWireCard(d.card),
    checklist: d.checklist.map(fromWireChecklistItem),
    comments: d.comments.map(fromWireComment),
  };
}

/** `listCards`'s answer. */
export const toCards = (v: WireCard[]): CardView[] => v.map(fromWireCard);
