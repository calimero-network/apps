/**
 * One read, kept live:
 *  - one read in flight at a time; a request during a read runs once after it
 *  - every event of the folder (an app instance), teammates' and your own,
 *    arrives on the app's event stream (`client.events`); a burst is coalesced
 *    ({@link EVENT_COALESCE_MS}) into one refetch
 *  - a read that went stale (folder, board or filter switched while it was in
 *    flight) is dropped rather than overwriting the newer one
 *
 * v1 waited for a joined context's state to sync before its first read
 * ("warming up") and refetched on a stream reconnect, since nothing replayed
 * missed events. An app on Calimero 1.0 is read from its log, so the first
 * read answers, and the stream resumes from the log index the read was at.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CalimeroClient } from '@calimero-network/mero-js';
import { MeroBoardClient } from '../generated/client';

/** How long a burst of events is gathered into one refetch. */
export const EVENT_COALESCE_MS = 200;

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
      // Stream closed (sign-out, folder left, network): the next write refetches.
    }
  })();
  return () => {
    clearTimeout(timer);
    abort.abort();
  };
}

/** Serialises an async read: concurrent calls coalesce into one trailing re-run. */
export function coalesceReads(read: () => Promise<void>): () => Promise<void> {
  let inFlight = false;
  let pending = false;
  const run = async (): Promise<void> => {
    if (inFlight) { pending = true; return; }
    inFlight = true;
    try {
      await read();
    } finally {
      inFlight = false;
      if (pending) { pending = false; void run(); }
    }
  };
  return run;
}

export interface ReadSink<T> {
  start: () => void;
  data: (next: T) => void;
  error: (err: unknown) => void;
  settle: () => void;
}

/**
 * A coalesced runner for one generation of `read`. When the read changes
 * (folder, board or filter switch) the hook bumps its generation; a result
 * from an older generation still in flight is dropped instead of overwriting
 * the newer one.
 */
export function generationRunner<T>(
  read: () => (() => Promise<T>) | null,
  isCurrent: () => boolean,
  sink: ReadSink<T>,
): () => Promise<void> {
  return coalesceReads(async () => {
    const r = read();
    if (!r || !isCurrent()) return;
    sink.start();
    try {
      const next = await r();
      if (isCurrent()) sink.data(next);
    } catch (err) {
      if (isCurrent()) sink.error(err);
    } finally {
      if (isCurrent()) sink.settle();
    }
  });
}

export interface LiveRead<T> {
  data: T | null;
  loading: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
  /** Replace the data locally (optimistic update); the next refresh overwrites it. */
  patch: (fn: (prev: T | null) => T | null) => void;
}

/**
 * `read` for the folder `appId`, refetched on each of its events. `read`
 * changing (a new board, filter or folder) starts a new generation.
 */
export function useLiveRead<T>(
  client: CalimeroClient,
  appId: string | null,
  read: (() => Promise<T>) | null,
): LiveRead<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const readRef = useRef(read);
  readRef.current = read;

  const runRef = useRef<() => Promise<void>>(async () => {});
  const generationRef = useRef(0);
  useEffect(() => {
    const generation = ++generationRef.current;
    setData(null);
    setError(null);
    setLoading(false);
    runRef.current = generationRunner<T>(
      () => readRef.current,
      () => generationRef.current === generation,
      {
        start: () => setLoading(true),
        data: (next) => {
          setData(next);
          setError(null);
        },
        error: (err) => setError(err instanceof Error ? err : new Error(String(err))),
        settle: () => setLoading(false),
      },
    );
    void runRef.current();
  }, [read]);

  const refresh = useCallback(() => runRef.current(), []);

  useEffect(() => {
    if (!appId) return;
    // The cheapest view there is: its answer's log index is where the stream starts.
    const head = async () =>
      (await new MeroBoardClient(client, appId).raw.listBoards({ includeArchived: false })).index;
    return watchEvents(client, appId, () => void runRef.current(), head);
  }, [client, appId]);

  const patch = useCallback((fn: (prev: T | null) => T | null) => setData(fn), []);

  return { data, loading, error, refresh, patch };
}
