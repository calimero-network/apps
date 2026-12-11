/**
 * Transcript segments on their way to the workspace. Each gets the meeting's
 * next number when it is queued; batches of at most 100 go out oldest first.
 * `appendSegments` skips numbers it already holds, so a batch whose answer was
 * lost is simply sent again. The queue is saved after every change, so a
 * restarted service worker carries on where it stopped. A batch the node
 * refuses for good (lib/retry.ts) is dropped and counted, never retried; a
 * `404` keeps it, marked `notFound` for the caller to check the workspace list.
 */
import { backoff, isPermanent, mayBeGone } from "./retry";
import { describe } from "./session";

export type Speaker = "you" | "others";

export interface QueuedSegment {
  seq: number;
  startMs: number;
  endMs: number;
  speaker: Speaker;
  /** Who said it, from the call page; "" or missing when unknown. */
  name?: string;
  text: string;
}

export interface QueueState {
  appId: string;
  meetingId: string;
  nextSeq: number;
  pending: QueuedSegment[];
  /** Failed sends in a row. */
  failures: number;
  /** No send before this time, ms. */
  retryAt: number;
  lastError: string | null;
  /** The last failed send was the node's `404`: the workspace may be gone, or a replica is behind. */
  notFound?: boolean;
  sent: number;
  /** Segments the node refused for good, and its last reason. */
  dropped?: { lines: number; why: string };
}

export interface QueueStore {
  load(): Promise<QueueState | null>;
  save(state: QueueState | null): Promise<void>;
}

export type Send = (appId: string, meetingId: string, batch: QueuedSegment[]) => Promise<void>;

export const BATCH = 100;

export function emptyQueue(appId: string, meetingId: string): QueueState {
  return { appId, meetingId, nextSeq: 0, pending: [], failures: 0, retryAt: 0, lastError: null, sent: 0 };
}

export class UploadQueue {
  private flushing: Promise<boolean> | null = null;

  private constructor(
    private state: QueueState,
    private readonly store: QueueStore,
    private readonly send: Send,
    private readonly now: () => number,
  ) {}

  /** A new meeting's queue. */
  static async start(
    appId: string,
    meetingId: string,
    store: QueueStore,
    send: Send,
    now: () => number = Date.now,
  ): Promise<UploadQueue> {
    const q = new UploadQueue(emptyQueue(appId, meetingId), store, send, now);
    await store.save(q.state);
    return q;
  }

  /** The saved queue, if a meeting was recording. */
  static async restore(store: QueueStore, send: Send, now: () => number = Date.now): Promise<UploadQueue | null> {
    const saved = await store.load();
    return saved ? new UploadQueue(saved, store, send, now) : null;
  }

  get snapshot(): Readonly<QueueState> {
    return this.state;
  }

  get pending(): number {
    return this.state.pending.length;
  }

  /** Numbers the segment and saves it. Returns its number. */
  async add(segment: Omit<QueuedSegment, "seq">): Promise<number> {
    const text = segment.text.trim();
    const seq = this.state.nextSeq;
    if (!text) return -1;
    this.state = {
      ...this.state,
      nextSeq: seq + 1,
      pending: [...this.state.pending, { ...segment, text: text.slice(0, 4_000), seq }],
    };
    await this.store.save(this.state);
    return seq;
  }

  /** Numbers the segments queued from now on from `seq` at least (numbers below it are someone else's). */
  async reserve(seq: number): Promise<void> {
    if (seq <= this.state.nextSeq) return;
    this.state = { ...this.state, nextSeq: seq };
    await this.store.save(this.state);
  }

  /** Whether a send may go now. */
  due(): boolean {
    return this.state.pending.length > 0 && this.now() >= this.state.retryAt;
  }

  /**
   * Sends the oldest batch if one is due. Returns whether the queue is empty
   * afterwards. One send at a time: a second call waits for the first.
   */
  async flush(force = false): Promise<boolean> {
    if (this.flushing) return this.flushing;
    this.flushing = this.flushOnce(force).finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async flushOnce(force: boolean): Promise<boolean> {
    if (this.state.pending.length === 0) return true;
    if (!force && !this.due()) return false;
    const batch = [...this.state.pending].sort((a, b) => a.seq - b.seq).slice(0, BATCH);
    try {
      await this.send(this.state.appId, this.state.meetingId, batch);
    } catch (e) {
      if (isPermanent(e)) return this.settle(batch, { dropped: { lines: (this.state.dropped?.lines ?? 0) + batch.length, why: describe(e) } });
      const failures = this.state.failures + 1;
      this.state = {
        ...this.state,
        failures,
        retryAt: this.now() + backoff(failures),
        lastError: describe(e),
        notFound: mayBeGone(e),
      };
      await this.store.save(this.state);
      return false;
    }
    return this.settle(batch, { sent: this.state.sent + batch.length });
  }

  /** Takes `batch` off the queue, sent or dropped for good. */
  private async settle(batch: QueuedSegment[], change: Partial<QueueState>): Promise<boolean> {
    const done = new Set(batch.map((s) => s.seq));
    this.state = {
      ...this.state,
      pending: this.state.pending.filter((s) => !done.has(s.seq)),
      failures: 0,
      retryAt: 0,
      lastError: null,
      notFound: false,
      ...change,
    };
    await this.store.save(this.state);
    return this.state.pending.length === 0;
  }

  /**
   * Sends everything now, backing off between its own failed sends, for at
   * most `attempts` of them. Returns whether it all went; the rest stays saved.
   */
  async drain(attempts = 6, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<boolean> {
    let failed = 0;
    while (this.state.pending.length > 0) {
      const before = this.state.failures;
      await this.flush(true);
      if (this.state.failures > before) {
        failed += 1;
        if (failed >= attempts) return false;
        await sleep(backoff(failed));
      }
    }
    return true;
  }

  /** Forgets the meeting (it ended and everything was sent, or the person discarded it). */
  async clear(): Promise<void> {
    await this.store.save(null);
  }
}
