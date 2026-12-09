import { useCallback, useMemo } from 'react';
import { useSignedIn } from '../sessionContext';
import { toBoards, type BoardView } from '../board';
import { useBoardClient } from './useBoardClient';
import { useLiveRead, type LiveRead } from './useLiveRead';
import { rankAfter } from '../utils/rank';

export interface UseBoardsReturn extends Omit<LiveRead<BoardView[]>, 'data' | 'patch'> {
  boards: BoardView[];
  ready: boolean;
  /** True once the current read (including the archived filter) has returned data. */
  loaded: boolean;
  createBoard: (name: string) => Promise<string | null>;
  renameBoard: (boardId: string, name: string) => Promise<void>;
  archiveBoard: (boardId: string, archived: boolean) => Promise<void>;
  moveBoard: (boardId: string, rank: string) => Promise<void>;
  deleteBoard: (boardId: string) => Promise<void>;
}

/** The boards of the folder `appId` (an app instance), by rank. */
export function useBoards(appId: string | null, includeArchived = false): UseBoardsReturn {
  const { client } = useSignedIn();
  const board = useBoardClient(appId);
  const read = useMemo(
    () => (board ? () => board.listBoards({ includeArchived }).then(toBoards) : null),
    [board, includeArchived],
  );
  const live = useLiveRead<BoardView[]>(client, appId, read);
  const { refresh: refreshLive } = live;
  const boards = useMemo(() => live.data ?? [], [live.data]);

  const after = useCallback(async (p: Promise<unknown>) => { await p; await refreshLive(); }, [refreshLive]);

  const createBoard = useCallback(async (name: string) => {
    if (!board) return null;
    const rank = rankAfter(boards.length ? boards[boards.length - 1].rank : null);
    const id = await board.createBoard({ name, rank });
    await refreshLive();
    return id;
  }, [board, boards, refreshLive]);

  return {
    boards,
    loading: live.loading,
    error: live.error,
    refresh: live.refresh,
    ready: board !== null,
    loaded: live.data !== null,
    createBoard,
    renameBoard: useCallback((boardId: string, name: string) => after(board!.renameBoard({ boardId, name })), [board, after]),
    archiveBoard: useCallback((boardId: string, archived: boolean) => after(board!.setBoardArchived({ boardId, archived })), [board, after]),
    moveBoard: useCallback((boardId: string, rank: string) => after(board!.moveBoard({ boardId, rank })), [board, after]),
    deleteBoard: useCallback((boardId: string) => after(board!.deleteBoard({ boardId })), [board, after]),
  };
}
