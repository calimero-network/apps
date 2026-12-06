/**
 * Live transcription by Cloud AI: each stretch of speech the offscreen page
 * cut and encoded (Opus in Ogg) is a piece, numbered as it comes, sent to the
 * workspace's contract (`transcribePiece`) a few at a time. The contract stores
 * a piece's lines when its transcript lands and says how each piece went in
 * `transcribing`, which is read while pieces are out.
 *
 * The contract's rules: a piece goes again only after it failed, at most
 * {@link MAX_TRIES} times in all. A refusal no retry fixes (Cloud AI not
 * approved, no access, the month's allowance used) stops Cloud AI for the
 * call: what was waiting is dropped and the person is offered the laptop's
 * speech model instead.
 *
 * Like the transcript queue (lib/queue.ts), the state is saved after every
 * change, and each piece's audio under its own key until it is done, so a
 * restarted service worker carries on with what was waiting. Pinned by
 * `cloudLive.test.ts`.
 */
import type { Speaker } from "./queue";

/** Pieces out with Cloud AI at once. */
export const CONCURRENCY = 3;
/** Sends of one piece in all (the contract refuses a fourth). */
export const MAX_TRIES = 3;
/** Least time between two reads of `transcribing`, unless one is forced. */
export const POLL_MS = 3_000;
/** The longest live stretch sent as one piece: a piece stays well under the contract's 240 KiB. */
export const CLOUD_MAX_STRETCH_MS = 25_000;
/** The audio kept waiting at most (base64url characters): pieces past it are dropped, not stored. */
export const MAX_WAITING_CHARS = 6 * 1024 * 1024;
/** How long the end of a call waits for the pieces still out, at most. */
export const DRAIN_MS = 4 * 60_000;

export type PieceStatus = "waiting" | "check" | "sent" | "done";

export interface LivePiece {
  index: number;
  speaker: Speaker;
  startMs: number;
  endMs: number;
  mime: string;
  /** Characters of base64url audio, kept under the piece's own key. */
  size: number;
  /**
   * `waiting` to be sent; `check` after a send whose answer was lost (the next
   * read of `transcribing` says whether it got there); `sent` with Cloud AI;
   * `done` once its lines are stored, until they are named.
   */
  status: PieceStatus;
  /** Sends that reached the contract. */
  tries: number;
  actionId: string;
  /** Lines it added, once done. */
  lines: number;
}

export interface CloudState {
  appId: string;
  meetingId: string;
  /** When the recording started (ms since the epoch), for naming lines from the call page. */
  startedAt: number;
  language: string;
  nextIndex: number;
  pieces: LivePiece[];
  /** Why Cloud AI stopped for this call, in words; null while it runs. */
  stopped: string | null;
  /** Lines Cloud AI stored. */
  lines: number;
  /** Pieces that never made it (failed for good, dropped when Cloud AI stopped, or too many waiting). */
  lost: number;
  /** Sends that failed in a row without an answer, and no send before `retryAt`. */
  failures: number;
  retryAt: number;
  lastError: string | null;
}

/** How one piece went, as `transcribing` says. */
export interface PieceView {
  index: number;
  status: string;
  reason: string;
  lines: number;
  actionId: string;
}

export interface CloudStore {
  load(): Promise<CloudState | null>;
  save(state: CloudState | null): Promise<void>;
  putAudio(index: number, audio: string): Promise<void>;
  getAudio(index: number): Promise<string | null>;
  dropAudio(index: number): Promise<void>;
}

export interface CloudNode {
  /** `transcribePiece`: answers the action's id. */
  send(
    state: Readonly<CloudState>,
    piece: { index: number; startMs: number; mime: string; audio: string; language: string; speaker: Speaker },
  ): Promise<string>;
  /** `transcribing` from `fromIndex`. */
  read(state: Readonly<CloudState>, fromIndex: number): Promise<PieceView[]>;
  /** A piece's lines are stored: name them, show them. A throw tries again at the next pump. */
  landed(state: Readonly<CloudState>, piece: Readonly<LivePiece>): Promise<void>;
}

/** Refusals no retry fixes: the workspace's Cloud AI is missing, refuses Sylence, or is out of allowance. */
const FATAL = /\b(NotLinked|NoAccess|OverMonthlyLimit|RequestOverLimit|NotUnitAdmin|NoCredits|NotApproved|AwaitingApproval|EgressOff)\b/;

/** Whether a refusal stops Cloud AI for the rest of the call. */
export function isFatal(reason: string): boolean {
  return (
    FATAL.test(reason) ||
    /^(not approved|awaiting approval):/i.test(reason.trim()) ||
    // An account's monthly limit on Cloud AI requests, checked on the node.
    /Cloud AI requests/.test(reason) ||
    // Cloud AI isn't turned on for the workspace at all.
    /no Private Inference|not (linked|connected) to Cloud AI/i.test(reason)
  );
}

/** A refusal that stops Cloud AI, in words for the person. */
export function explainRefusal(reason: string): string {
  const r = reason.trim();
  if (/\bNotLinked\b|no Private Inference|not (linked|connected) to Cloud AI/i.test(r)) {
    return "This workspace isn't connected to Cloud AI yet.";
  }
  if (/\b(NotApproved|AwaitingApproval)\b|^(not approved|awaiting approval):/i.test(r)) {
    return "Your organization hasn't approved Cloud AI for Sylence yet.";
  }
  if (/\bNoAccess\b/.test(r)) return "This workspace's Cloud AI doesn't let Sylence ask it.";
  if (/\b(OverMonthlyLimit|RequestOverLimit)\b/.test(r)) return "This workspace has used its Cloud AI allowance for the month.";
  if (/Cloud AI requests/.test(r)) return "You have used this month's Cloud AI requests.";
  if (/\bNoCredits\b/.test(r)) return "No Cloud AI calls left.";
  if (/\bEgressOff\b/.test(r)) return "This workspace's Cloud AI is turned off.";
  return "Cloud AI refused to transcribe this call.";
}

/** The wait after `failures` sends in a row went unanswered: 1 s, 2 s, 4 s … at most a minute. */
export function backoff(failures: number): number {
  return failures <= 0 ? 0 : Math.min(60_000, 1_000 * 2 ** (failures - 1));
}

const out = (p: LivePiece) => p.status === "sent" || p.status === "check";

export class CloudQueue {
  private pumping: Promise<void> | null = null;
  private again = false;
  private lastRead = 0;

  private constructor(
    private state: CloudState,
    private readonly store: CloudStore,
    private readonly node: CloudNode,
    private readonly now: () => number,
  ) {}

  /** A new call's pieces. */
  static async start(
    init: Pick<CloudState, "appId" | "meetingId" | "startedAt" | "language">,
    store: CloudStore,
    node: CloudNode,
    now: () => number = Date.now,
  ): Promise<CloudQueue> {
    const q = new CloudQueue(
      { ...init, nextIndex: 0, pieces: [], stopped: null, lines: 0, lost: 0, failures: 0, retryAt: 0, lastError: null },
      store,
      node,
      now,
    );
    await store.save(q.state);
    return q;
  }

  /** The saved pieces, if a call was being transcribed by Cloud AI. */
  static async restore(store: CloudStore, node: CloudNode, now: () => number = Date.now): Promise<CloudQueue | null> {
    const saved = await store.load();
    return saved ? new CloudQueue(saved, store, node, now) : null;
  }

  get snapshot(): Readonly<CloudState> {
    return this.state;
  }

  /** Pieces not yet done. */
  get pending(): number {
    return this.state.pieces.filter((p) => p.status !== "done").length;
  }

  /** Nothing waiting or out: every piece is stored and named, or lost. */
  get settled(): boolean {
    return this.state.pieces.length === 0;
  }

  /** The first line number no piece sent so far can use (pieces number their lines from `index * 100`). */
  get nextSeq(): number {
    return this.state.nextIndex * 100;
  }

  private async save(change: Partial<CloudState>): Promise<void> {
    this.state = { ...this.state, ...change };
    await this.store.save(this.state);
  }

  private async update(index: number, change: Partial<LivePiece>): Promise<void> {
    await this.save({ pieces: this.state.pieces.map((p) => (p.index === index ? { ...p, ...change } : p)) });
  }

  private async remove(index: number, lost: boolean): Promise<void> {
    await this.store.dropAudio(index);
    await this.save({ pieces: this.state.pieces.filter((p) => p.index !== index), lost: this.state.lost + (lost ? 1 : 0) });
  }

  /** Numbers a stretch and keeps it to send. Returns its index, or -1 when Cloud AI stopped or too much is waiting. */
  async add(piece: { speaker: Speaker; startMs: number; endMs: number; mime: string; audio: string; startedAt?: number }): Promise<number> {
    if (this.state.stopped || !piece.audio) return -1;
    if (!this.state.startedAt && piece.startedAt) await this.save({ startedAt: piece.startedAt });
    const waiting = this.state.pieces.reduce((n, p) => n + (p.status === "done" ? 0 : p.size), 0);
    const index = this.state.nextIndex;
    if (waiting + piece.audio.length > MAX_WAITING_CHARS) {
      await this.save({ nextIndex: index + 1, lost: this.state.lost + 1 });
      return -1;
    }
    await this.store.putAudio(index, piece.audio);
    const row: LivePiece = {
      index,
      speaker: piece.speaker,
      startMs: piece.startMs,
      endMs: piece.endMs,
      mime: piece.mime,
      size: piece.audio.length,
      status: "waiting",
      tries: 0,
      actionId: "",
      lines: 0,
    };
    await this.save({ nextIndex: index + 1, pieces: [...this.state.pieces, row] });
    return index;
  }

  /**
   * Reads how the pieces out went, names the ones done, and sends what waits,
   * at most {@link CONCURRENCY} out. One pump at a time: a call meanwhile runs
   * one more after it.
   */
  async pump(force = false): Promise<void> {
    if (this.pumping) {
      this.again = true;
      return this.pumping;
    }
    this.pumping = (async () => {
      do {
        this.again = false;
        await this.pumpOnce(force);
      } while (this.again);
    })().finally(() => {
      this.pumping = null;
    });
    return this.pumping;
  }

  private async pumpOnce(force: boolean): Promise<void> {
    if (this.state.pieces.some(out) && (force || this.now() - this.lastRead >= POLL_MS)) await this.read();
    for (const p of this.state.pieces.filter((x) => x.status === "done")) {
      try {
        await this.node.landed(this.state, p);
        await this.remove(p.index, false);
      } catch {
        // Named at the next pump.
      }
    }
    await this.sendWaiting();
  }

  private async read(): Promise<void> {
    const outs = this.state.pieces.filter(out);
    const from = Math.min(...outs.map((p) => p.index));
    let views: PieceView[];
    try {
      views = await this.node.read(this.state, from);
    } catch {
      return; // Read again at the next pump.
    }
    this.lastRead = this.now();
    const byIndex = new Map(views.map((v) => [v.index, v]));
    const last = views.length ? views[views.length - 1]!.index : -1;
    for (const p of outs) {
      const v = byIndex.get(p.index);
      if (!v) {
        // A send whose answer was lost and that never got there: send it again.
        if (p.status === "check" && (views.length < 500 || p.index < last)) await this.update(p.index, { status: "waiting", tries: Math.max(0, p.tries - 1) });
        continue;
      }
      if (p.status === "sent" && v.actionId && p.actionId && v.actionId !== p.actionId) continue;
      if (v.status === "sent") {
        if (p.status === "check") await this.update(p.index, { status: "sent", actionId: v.actionId });
      } else if (v.status === "done") {
        await this.store.dropAudio(p.index);
        await this.update(p.index, { status: "done", lines: v.lines, actionId: v.actionId });
        await this.save({ lines: this.state.lines + v.lines });
      } else if (v.status === "failed") {
        await this.failed(p, v.reason || "Cloud AI could not transcribe it");
      }
    }
  }

  /** A piece failed: sent again while it may be, else lost; a refusal no retry fixes stops Cloud AI. */
  private async failed(p: LivePiece, reason: string): Promise<void> {
    if (isFatal(reason) || this.state.stopped) {
      await this.remove(p.index, true);
      await this.stop(reason);
      return;
    }
    if (p.tries < MAX_TRIES) await this.update(p.index, { status: "waiting", actionId: "" });
    else await this.remove(p.index, true);
    await this.save({ lastError: reason });
  }

  private async sendWaiting(): Promise<void> {
    while (!this.state.stopped && this.now() >= this.state.retryAt) {
      if (this.state.pieces.filter(out).length >= CONCURRENCY) return;
      const p = this.state.pieces.find((x) => x.status === "waiting");
      if (!p) return;
      const audio = await this.store.getAudio(p.index);
      if (!audio) {
        await this.remove(p.index, true);
        continue;
      }
      // Counted before the answer: a send whose answer is lost may still have got there.
      await this.update(p.index, { status: "check", tries: p.tries + 1 });
      try {
        const actionId = await this.node.send(this.state, {
          index: p.index,
          startMs: p.startMs,
          mime: p.mime,
          audio,
          language: this.state.language,
          speaker: p.speaker,
        });
        await this.update(p.index, { status: "sent", actionId });
        await this.save({ failures: 0, retryAt: 0, lastError: null });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        if (isFatal(reason)) {
          await this.remove(p.index, true);
          await this.stop(reason);
          return;
        }
        if (/sent \d+ times already/.test(reason)) {
          await this.remove(p.index, true);
          continue;
        }
        // In flight or done already ("being transcribed", "transcribed already") stays `check`:
        // the next read says which. Anything else (offline) is read too, after a backoff.
        if (!/being transcribed|transcribed already/.test(reason)) {
          const failures = this.state.failures + 1;
          await this.save({ failures, retryAt: this.now() + backoff(failures), lastError: reason });
          return;
        }
      }
    }
  }

  /** Stops Cloud AI for the call when `reason` is a refusal no retry fixes: what waits is dropped; pieces out may still land. */
  async stop(reason: string): Promise<void> {
    if (this.state.stopped || !isFatal(reason)) return;
    const waiting = this.state.pieces.filter((p) => p.status === "waiting");
    for (const p of waiting) await this.store.dropAudio(p.index);
    await this.save({
      stopped: explainRefusal(reason),
      lastError: reason,
      pieces: this.state.pieces.filter((p) => p.status !== "waiting"),
      lost: this.state.lost + waiting.length,
    });
  }

  /**
   * The call ended: pumps until every piece is done and named, or `ms` passes;
   * what is still out then counts as lost. Returns whether everything made it.
   */
  async drain(ms = DRAIN_MS, sleep: (ms: number) => Promise<void> = (t) => new Promise((r) => setTimeout(r, t))): Promise<boolean> {
    const until = this.now() + ms;
    for (;;) {
      await this.pump(true);
      if (this.settled) return this.state.lost === 0;
      if (this.now() >= until) break;
      await sleep(Math.max(0, Math.min(POLL_MS, this.state.retryAt - this.now(), until - this.now())) || POLL_MS);
    }
    for (const p of this.state.pieces) await this.store.dropAudio(p.index);
    await this.save({ pieces: [], lost: this.state.lost + this.state.pieces.length });
    return false;
  }

  /** Forgets the call. */
  async clear(): Promise<void> {
    for (const p of this.state.pieces) await this.store.dropAudio(p.index);
    await this.store.save(null);
  }
}
