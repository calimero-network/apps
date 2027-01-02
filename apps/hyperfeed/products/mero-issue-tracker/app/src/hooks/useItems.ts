/**
 * useIssues: the active project's board.
 *
 * Reads go through `MeroIssueTrackerClient` (generated from logic/res/abi.json) (`listIssues` filtered on the
 * node, `getStatusCounts` from the contract's maintained counts). Changes,
 * teammates' and your own, arrive on the app's event stream (`client.events`),
 * coalesced into one refetch; a write settles once the refetch its own event
 * starts has landed, so it costs one read, not two. With no event within
 * {@link ECHO_WAIT_MS} (the stream closed), the write refetches itself. v1 waited for a joined
 * context's state to sync before its first read ("warming up"); an app on
 * Calimero 1.0 is read from its log, so the first read answers.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CalimeroClient } from '@calimero-network/mero-js';

import { MeroIssueTrackerClient } from '../generated/client';
import { toIssueDetail, toIssues, toStatusCounts, type CommentView, type IssueDetail, type IssueView, type NewIssue } from '../tracker';

export type { IssueView, CommentView, IssueDetail, NewIssue };

/** How long a burst of events is gathered into one refetch. */
export const EVENT_COALESCE_MS = 200;

/** How long a write waits for its own event before it refetches without one. */
export const ECHO_WAIT_MS = 1500;

export interface IssueFilters {
  status: string;
  /** Any of these: an account, and the name an earlier version stored for it. Empty for no filter. */
  assignees: string[];
  label: string;
}

export interface UseIssuesArgs {
  client: CalimeroClient;
  /** The project: an app instance id, or null when none is open. */
  appId: string | null;
  filters: IssueFilters;
  after?: () => void;
}

export interface UseIssuesReturn {
  issues: IssueView[];
  counts: Record<string, number>;
  loading: boolean;
  error: Error | null;
  ready: boolean;
  refresh: () => Promise<void>;
  createIssue: (issue: NewIssue) => Promise<void>;
  setTitle: (issueId: string, title: string) => Promise<void>;
  setKind: (issueId: string, kind: string) => Promise<void>;
  setDue: (issueId: string, due: string | null) => Promise<void>;
  setStatus: (issueId: string, status: string) => Promise<void>;
  setSummary: (issueId: string, summary: string) => Promise<void>;
  setImpact: (issueId: string, impact: string) => Promise<void>;
  setRepro: (issueId: string, repro: string) => Promise<void>;
  setResolutionCriteria: (issueId: string, resolutionCriteria: string) => Promise<void>;
  setPriority: (issueId: string, priority: string) => Promise<void>;
  setAssignee: (issueId: string, assignee: string | null) => Promise<void>;
  addLabel: (issueId: string, label: string) => Promise<void>;
  removeLabel: (issueId: string, label: string) => Promise<void>;
  getIssue: (issueId: string) => Promise<IssueDetail>;
  deleteIssue: (issueId: string) => Promise<void>;
  addComment: (issueId: string, body: string) => Promise<void>;
  editComment: (commentId: string, newBody: string) => Promise<void>;
  deleteComment: (commentId: string) => Promise<void>;
}

/**
 * Calls `onChange` (coalesced) for each event of `app` until the returned
 * stop. The stream starts after `head()`, the log index the app is at: what is
 * already committed is what the first read covers, not replayed.
 */
export function watchEvents(
  client: Pick<CalimeroClient, 'events'>,
  app: string,
  onChange: () => void,
  head: () => Promise<number>,
): () => void {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  void (async () => {
    try {
      const from = (await head()) + 1;
      if (abort.signal.aborted) return;
      for await (const _event of client.events(app, from, abort.signal)) {
        clearTimeout(timer);
        timer = setTimeout(onChange, EVENT_COALESCE_MS);
      }
    } catch {
      // Stream closed (sign-out, project left, network): the next write refetches.
    }
  })();
  return () => {
    clearTimeout(timer);
    abort.abort();
  };
}

export function useIssues({ client, appId, filters, after }: UseIssuesArgs): UseIssuesReturn {
  const [issues, setIssues] = useState<IssueView[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const runningRef = useRef<Promise<void> | null>(null);
  const pendingRef = useRef(false);
  /** Writes waiting for the refetch their own event starts ({@link write}). */
  const echoRef = useRef(new Set<() => void>());

  const board: MeroIssueTrackerClient | null = useMemo(
    () => (appId ? new MeroIssueTrackerClient(client, appId, { after }) : null),
    [client, appId, after],
  );

  const { status, assignees, label } = filters;

  const readOnce = useCallback(async () => {
    if (!board) return;
    setLoading(true);
    try {
      const [list, statusCounts] = await Promise.all([
        Promise.all(
          (assignees.length ? assignees : [null]).map((assignee) =>
            board.listIssues({ status: status || null, assignee, label: label || null }).then(toIssues),
          ),
        ).then((lists) => (lists.length > 1 ? lists.flat().sort((a, b) => a.created_at - b.created_at) : lists[0])),
        board.getStatusCounts().then(toStatusCounts),
      ]);
      setIssues(list);
      setCounts(Object.fromEntries(statusCounts.map((c) => [c.status, c.count])));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setLoading(false);
    }
  }, [board, status, assignees, label]);

  const readRef = useRef(readOnce);
  readRef.current = readOnce;

  /** One read at a time; asked during one, one more after it. Settles once the reads asked for have landed. */
  const refresh = useCallback((): Promise<void> => {
    if (runningRef.current) {
      pendingRef.current = true;
      return runningRef.current;
    }
    const run = (async () => {
      try {
        do {
          pendingRef.current = false;
          await readRef.current();
        } while (pendingRef.current);
      } finally {
        runningRef.current = null;
      }
    })();
    runningRef.current = run;
    return run;
  }, []);

  useEffect(() => {
    setIssues([]);
    setCounts({});
  }, [board]);

  useEffect(() => {
    void refresh();
  }, [readOnce, refresh]);

  useEffect(() => {
    if (!appId) return;
    const head = async () => (await new MeroIssueTrackerClient(client, appId).raw.getStatusCounts()).index;
    return watchEvents(
      client,
      appId,
      () => {
        const waiting = [...echoRef.current];
        echoRef.current.clear();
        void refresh().finally(() => waiting.forEach((done) => done()));
      },
      head,
    );
  }, [client, appId, refresh]);

  const write = useCallback(
    async (op: (t: MeroIssueTrackerClient) => Promise<unknown>) => {
      if (!board) return;
      await op(board);
      // The write's own event refetches; without one in time, refetch here.
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          echoRef.current.delete(done);
          void refresh().finally(resolve);
        }, ECHO_WAIT_MS);
        echoRef.current.add(done);
      });
    },
    [board, refresh],
  );

  const getIssue = useCallback(
    async (issueId: string) => {
      if (!board) throw new Error('No project is open');
      return toIssueDetail(await board.getIssue({ issueId }));
    },
    [board],
  );

  return {
    issues,
    counts,
    loading,
    error,
    ready: board !== null,
    refresh,
    createIssue: (issue) => write((t) => t.createIssue(issue)),
    setTitle: (id, next) => write((t) => t.setTitle({ issueId: id, title: next })),
    setKind: (id, next) => write((t) => t.setKind({ issueId: id, kind: next })),
    setDue: (id, next) => write((t) => t.setDue({ issueId: id, due: next })),
    setStatus: (id, next) => write((t) => t.setStatus({ issueId: id, status: next })),
    setSummary: (id, next) => write((t) => t.setSummary({ issueId: id, summary: next })),
    setImpact: (id, next) => write((t) => t.setImpact({ issueId: id, impact: next })),
    setRepro: (id, next) => write((t) => t.setRepro({ issueId: id, repro: next })),
    setResolutionCriteria: (id, next) =>
      write((t) => t.setResolutionCriteria({ issueId: id, resolutionCriteria: next })),
    setPriority: (id, next) => write((t) => t.setPriority({ issueId: id, priority: next })),
    setAssignee: (id, next) => write((t) => t.setAssignee({ issueId: id, assignee: next })),
    addLabel: (id, l) => write((t) => t.addLabel({ issueId: id, label: l })),
    removeLabel: (id, l) => write((t) => t.removeLabel({ issueId: id, label: l })),
    getIssue,
    deleteIssue: (id) => write((t) => t.deleteIssue({ issueId: id })),
    addComment: (id, body) => write((t) => t.addComment({ issueId: id, body })),
    editComment: (id, body) => write((t) => t.editComment({ commentId: id, newBody: body })),
    deleteComment: (id) => write((t) => t.deleteComment({ commentId: id })),
  };
}
