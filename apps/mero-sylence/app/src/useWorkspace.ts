import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NotFound, newIdempotencyKey } from "@calimero-network/mero-js";
import type { AppEvent, Audio } from "./generated/client";
import { sylenceClient, type MeroSylenceClient } from "./sylenceApi";
import { useSignedIn } from "./sessionContext";
import { visibleInterval } from "./lib/visibleInterval";
import { describeError, meetingOf, record, track } from "./lib/devlog";
import { listWorkspaces } from "./lib/orgs";
import { backoffMs, sleep, withRetry } from "./lib/retry";

/** Re-read on a timer too: a dropped stream must not leave the workspace stale. */
const POLL_MS = 30_000;

/** After a write of yours, how long the event stream has to deliver it before a re-read anyway. */
export const SETTLE_MS = 1_500;

/** How long after a 404 the workspace list is read to confirm the workspace is gone. */
const CONFIRM_LOST_MS = 2_000;

/** The longest pause before the event stream is opened again. */
const STREAM_MAX_DELAY_MS = 30_000;

export type EventListener = (event: AppEvent) => void;

/**
 * The Sylence client bound to this workspace (an app instance), a `version`
 * that bumps when anything may have changed, and `subscribe` for the app's
 * events as they arrive: a meeting page re-reads only the transcript range a
 * `TranscriptChanged` names instead of the whole meeting.
 *
 * The stream starts at the log's head, and opens again (from the head, after
 * a re-read) whenever it closes. The safety-net poll skips ticks while
 * the tab is hidden. `onLost` runs once the node no longer admits this account:
 * a 404 alone may be a node that does not have the workspace yet, so it is
 * believed only when the account's workspace list, read again, agrees.
 */
export function useWorkspace(appId: string, onLost?: () => void) {
  const { client: calimero, after, source } = useSignedIn();
  const lost = useRef(onLost);
  useEffect(() => {
    lost.current = onLost;
    return () => {
      lost.current = undefined;
    };
  }, [onLost]);
  const suspectLost = useMemo(
    () =>
      confirmLost(
        () => listWorkspaces(calimero, source).then((rows) => rows.some((w) => w.appId === appId)).finally(after),
        () => lost.current?.(),
      ),
    [calimero, source, appId, after],
  );
  const client = useMemo(
    () => sylenceClient(admitted(calimero, suspectLost), appId, after),
    [calimero, appId, after, suspectLost],
  );

  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const listeners = useRef(new Set<EventListener>());
  const subscribe = useCallback((fn: EventListener) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  useEffect(() => visibleInterval(bump, POLL_MS), [bump]);

  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streaming = useRef(false);
  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      for (let drops = 0; ; drops++) {
        try {
          const from = (await client.raw.myAccount()).index + 1;
          streaming.current = true;
          for await (const event of client.events(from, abort.signal)) {
            drops = 0;
            for (const fn of listeners.current) fn(event);
            if (settle.current) clearTimeout(settle.current);
            settle.current = null;
            if (pending.current) clearTimeout(pending.current);
            pending.current = setTimeout(() => {
              pending.current = null;
              bump();
            }, 250);
          }
        } catch (e) {
          if (!abort.signal.aborted && e instanceof NotFound) suspectLost();
        } finally {
          streaming.current = false;
        }
        if (abort.signal.aborted) return;
        // Closed or failed (a node restarting): re-read what it missed, then open it again.
        bump();
        await sleep(backoffMs(drops, Math.random, STREAM_MAX_DELAY_MS));
        if (abort.signal.aborted) return;
      }
    })();
    return () => {
      abort.abort();
      if (pending.current) clearTimeout(pending.current);
      if (settle.current) clearTimeout(settle.current);
    };
  }, [client, bump, suspectLost]);

  /** Run one contract call; its event re-reads, or a re-read follows if none comes. */
  const act = useCallback(
    async <T,>(fn: (c: MeroSylenceClient) => Promise<T>): Promise<T> => {
      try {
        return await fn(client);
      } finally {
        if (!streaming.current) bump();
        else {
          if (settle.current) clearTimeout(settle.current);
          settle.current = setTimeout(() => {
            settle.current = null;
            bump();
          }, SETTLE_MS);
        }
      }
    },
    [client, bump],
  );

  /** The workspace's recordings: sent in parts as call bodies, read back as one stream for playback. */
  const blobs = useMemo(
    () => workspaceBlobs(calimero, appId, after, (args) => act((c) => c.attachAudio(args))),
    [calimero, appId, after, act],
  );

  return { client: client as MeroSylenceClient | null, version, act, subscribe, blobs };
}

/** The most one call's byte body carries: a recording goes up in parts of this size. */
export const AUDIO_PART_BYTES = 16 * 1024 * 1024;

export interface WorkspaceBlobs {
  /** The app instance the recordings belong to (scopes anything cached locally). */
  appId: string;
  /**
   * Sends `bytes` as meeting `meetingId`'s recording, in parts of at most 16 MiB
   * (`audioPart`), and attaches them (`attachAudio`); answers the meeting's audio.
   */
  upload(meetingId: string, bytes: Uint8Array, mime: string, durationMs: number): Promise<Audio>;
  /** The meeting's recording, streamed by the `audio` view and checked as it arrives. */
  download(meetingId: string): Promise<ArrayBuffer>;
}

interface BlobClient {
  callWithBody(app: string, method: string, args: unknown, data: Uint8Array, options?: { idempotencyKey?: string }): Promise<unknown>;
  viewStream(app: string, method: string, args: unknown): AsyncGenerator<Uint8Array, unknown>;
}

/** The parts `bytes` is sent in: at most {@link AUDIO_PART_BYTES} each. */
export function audioParts(bytes: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let at = 0; at < bytes.byteLength; at += AUDIO_PART_BYTES) parts.push(bytes.subarray(at, at + AUDIO_PART_BYTES));
  return parts;
}

/** The app instance's recordings through the signed-in client; `after` runs after each request. */
export function workspaceBlobs(
  calimero: unknown,
  appId: string,
  after: () => void = () => {},
  attach: (args: { meetingId: string; parts: number; mime: string; durationMs: number }) => Promise<{ audio?: Audio | null }> = () =>
    Promise.reject(new Error("no workspace")),
): WorkspaceBlobs {
  const c = calimero as BlobClient;
  return {
    appId,
    async upload(meetingId, bytes, mime, durationMs) {
      const parts = audioParts(bytes);
      try {
        for (let index = 0; index < parts.length; index++) {
          const part = parts[index]!;
          const key = newIdempotencyKey();
          await withRetry(() =>
            track("upload", "audioPart", meetingId, () => c.callWithBody(appId, "audioPart", { meetingId, index }, part, { idempotencyKey: key }), {
              index,
              bytes: part.byteLength,
            }),
          );
        }
      } finally {
        after();
      }
      const m = await attach({ meetingId, parts: parts.length, mime, durationMs });
      if (!m.audio) throw new Error("the workspace kept no recording");
      return m.audio;
    },
    async download(meetingId) {
      const started = now();
      let got = 0;
      try {
        const out = await withRetry(() => readAll(meetingId, (n) => (got = n)));
        record({ kind: "stream", name: "audio", meeting: meetingId, ok: true, ms: Math.round(now() - started), detail: { bytes: got } });
        return out;
      } catch (e) {
        record({ kind: "stream", name: "audio", meeting: meetingId, ok: false, ms: Math.round(now() - started), ...describeError(e), detail: { bytes: got } });
        throw e;
      } finally {
        after();
      }
    },
  };

  async function readAll(meetingId: string, progress: (bytes: number) => void): Promise<ArrayBuffer> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const stream = c.viewStream(appId, "audio", { meetingId });
    for (;;) {
      const next = await stream.next();
      if (next.done) break;
      chunks.push(next.value);
      size += next.value.byteLength;
      progress(size);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }
    return out.buffer;
  }
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export type Workspace = ReturnType<typeof useWorkspace>;

type Transport = Parameters<typeof sylenceClient>[0];

/**
 * A check, after {@link CONFIRM_LOST_MS}, of whether the workspace is still
 * listed; `onLost` only on a definite no. One check at a time.
 */
function confirmLost(stillListed: () => Promise<boolean>, onLost: () => void): () => void {
  let checking = false;
  return () => {
    if (checking) return;
    checking = true;
    void sleep(CONFIRM_LOST_MS)
      .then(stillListed)
      .then((listed) => {
        if (!listed) onLost();
      })
      // A list that could not be read says nothing either way.
      .catch(() => undefined)
      .finally(() => {
        checking = false;
      });
  };
}

/**
 * `client` with transient failures retried, and `onNotFound` run when the node
 * answers that the app is not there for this account.
 */
export function admitted(client: Transport, onNotFound: () => void): Transport {
  const check = (e: unknown): never => {
    if (e instanceof NotFound && typeof (e as { appCode?: unknown }).appCode !== "string") onNotFound();
    throw e;
  };
  return {
    ...client,
    apps: {
      // Every call and view goes in the developer logs: method, call id, time, how it went.
      call: (args, options) => {
        // One key for every try: the node runs the call once, however often it arrives.
        const keyed = { ...args, idempotencyKey: args.idempotencyKey ?? newIdempotencyKey() };
        return withRetry(() => track("call", args.method, meetingOf(args.args), () => client.apps.call(keyed, options)), options?.signal).catch(check);
      },
      view: (args, options) =>
        withRetry(() => track("view", args.method, meetingOf(args.args), () => client.apps.view(args, options)), options?.signal).catch(check),
    },
    events: client.events?.bind(client),
  };
}

/**
 * Read `load` whenever `version` (or anything in `deps`) moves, or on `retry`.
 * Keeps the last good value while re-reading, and reports a failed read without dropping it.
 */
export function useRead<T>(
  client: MeroSylenceClient | null,
  version: number,
  load: (c: MeroSylenceClient) => Promise<T>,
  deps: unknown[],
): { data: T | null; error: Error | null; loading: boolean; retry: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [tries, setTries] = useState(0);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (!client) return;
    let live = true;
    setLoading(true);
    loadRef
      .current(client)
      .then((v) => {
        if (!live) return;
        setData(v);
        setError(null);
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e : new Error(String(e)));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, version, tries, ...deps]);

  return { data, error, loading, retry };
}
