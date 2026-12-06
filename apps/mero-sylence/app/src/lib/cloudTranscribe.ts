import type { AppEvent, PieceView } from "../generated/client";
import { explainAiFailure } from "./analyzeWith";
import type { Piece } from "./cloudPieces";

/**
 * Sending a recording's pieces to Cloud AI through the contract
 * (`transcribePiece`), a few at a time, and hearing how each went: the
 * contract stores a piece's lines when its transcript lands and says so in
 * `transcribing`; the events (`PieceDone`, `AiFailed`, `ActionFailed`) only
 * make the page look sooner. Pinned by `cloudTranscribe.test.ts`.
 */

/** Pieces in flight at once. */
export const CONCURRENCY = 3;
/** Times a failed piece is sent again. */
export const RETRIES = 2;
/** How often the page reads `transcribing` while pieces are in flight. */
export const POLL_MS = 3_000;
/** A piece with no answer this long is taken as failed (and sent again). */
export const PIECE_TIMEOUT_MS = 180_000;

/** How a piece went. */
export type Outcome = { ok: true; lines: number } | { ok: false; reason: string };

/** Refusals no retry fixes: the workspace's Cloud AI is missing, refuses Sylence, or is out of allowance. */
const FATAL = /\b(NotLinked|NoAccess|OverMonthlyLimit|RequestOverLimit|NotUnitAdmin|NoCredits|NotApproved|AwaitingApproval|EgressOff)\b/;

/** Whether a piece's failure stops the whole run. */
export function isFatal(reason: string): boolean {
  return (
    FATAL.test(reason) ||
    /^(not approved|awaiting approval):/i.test(reason.trim()) ||
    // The workspace's own monthly limit on Cloud AI requests, checked on the node.
    /Cloud AI requests/.test(reason)
  );
}

/** A refusal that ends the run: its message is for the person, in words. */
export class CloudAiRefused extends Error {}

/**
 * Who is waiting for which piece, by the action that sent it. `refresh` reads
 * the contract's `transcribing` from the lowest piece still waited on and
 * settles the ones it shows done or failed for that action; `onEvent` settles
 * a refusal at once (`ActionFailed`) and refreshes on the others.
 */
export class PieceTracker {
  private waiting = new Map<string, { index: number; settle: (o: Outcome) => void; timer: ReturnType<typeof setTimeout> }>();
  private poll: ReturnType<typeof setInterval> | null = null;
  private reading = false;
  private again = false;

  constructor(
    private read: (fromIndex: number) => Promise<PieceView[]>,
    private opts: { pollMs?: number; timeoutMs?: number } = {},
  ) {}

  /** Resolves once piece `index`, sent by action `actionId`, is done or failed. */
  wait(index: number, actionId: string): Promise<Outcome> {
    return new Promise<Outcome>((resolve) => {
      const timer = setTimeout(() => this.settle(actionId, { ok: false, reason: "Cloud AI did not answer in time" }), this.opts.timeoutMs ?? PIECE_TIMEOUT_MS);
      this.waiting.set(actionId, { index, settle: resolve, timer });
      this.poll ??= setInterval(() => void this.refresh(), this.opts.pollMs ?? POLL_MS);
    });
  }

  private settle(actionId: string, outcome: Outcome) {
    const w = this.waiting.get(actionId);
    if (!w) return;
    clearTimeout(w.timer);
    this.waiting.delete(actionId);
    if (!this.waiting.size && this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
    w.settle(outcome);
  }

  /** Reads how the pieces waited on went; one read at a time, one more if asked meanwhile. */
  async refresh(): Promise<void> {
    if (this.reading) {
      this.again = true;
      return;
    }
    this.reading = true;
    try {
      do {
        this.again = false;
        if (!this.waiting.size) return;
        const from = Math.min(...[...this.waiting.values()].map((w) => w.index));
        let pieces: PieceView[];
        try {
          pieces = await this.read(from);
        } catch {
          return; // The next poll reads again.
        }
        for (const p of pieces) {
          if (!this.waiting.has(p.actionId)) continue;
          if (p.status === "done") this.settle(p.actionId, { ok: true, lines: p.lines });
          else if (p.status === "failed") this.settle(p.actionId, { ok: false, reason: p.reason || "Cloud AI could not transcribe it" });
        }
      } while (this.again);
    } finally {
      this.reading = false;
    }
  }

  /** A workspace event: a refusal of a sending action settles its piece; news of a piece reads them again. */
  onEvent(event: AppEvent, meetingId: string): void {
    if (event.kind === "ActionFailed") {
      if (this.waiting.has(event.data.actionId)) this.settle(event.data.actionId, { ok: false, reason: event.data.reason });
      return;
    }
    const about = (event.kind === "PieceDone" || event.kind === "AiFailed" || event.kind === "TranscriptChanged") && event.data.meetingId === meetingId;
    if (about) void this.refresh();
  }

  /** Stops waiting: every piece still waited on is settled as cancelled. */
  stop(): void {
    for (const id of [...this.waiting.keys()]) this.settle(id, { ok: false, reason: "cancelled" });
  }
}

export interface CloudRun {
  /** Pieces sent and settled, as the count goes up. */
  onProgress?: (done: number, total: number) => void;
  /** Whether to stop (a cancel): no new piece is sent. */
  stopped?: () => boolean;
  concurrency?: number;
  retries?: number;
}

/** What a run did: the lines stored, and the pieces that did not make it with why. */
export interface CloudResult {
  lines: number;
  failed: { index: number; startMs: number; reason: string }[];
}

/**
 * Sends `pieces` (made as they are needed) with `send`, at most `concurrency` in
 * flight, each waited on with `wait` until it is done or failed; a failed piece
 * is sent again up to `retries` times. A refusal no retry fixes ({@link isFatal})
 * stops the run with {@link CloudAiRefused}, its message in words. `total` is how
 * many pieces there will be, about, for the progress.
 */
export async function sendPieces(
  pieces: AsyncIterable<Piece> | Iterable<Piece>,
  total: () => number,
  send: (piece: Piece) => Promise<string>,
  wait: (piece: Piece, actionId: string) => Promise<Outcome>,
  run: CloudRun = {},
): Promise<CloudResult> {
  const { concurrency = CONCURRENCY, retries = RETRIES } = run;
  const iterator = Symbol.asyncIterator in pieces ? pieces[Symbol.asyncIterator]() : (pieces as Iterable<Piece>)[Symbol.iterator]();
  const result: CloudResult = { lines: 0, failed: [] };
  let done = 0;
  let fatal: Error | null = null;
  /** The next piece; one taker at a time, since the encoder makes them in order. */
  let taking: Promise<unknown> = Promise.resolve();
  const next = (): Promise<IteratorResult<Piece>> => {
    const got = taking.then(() => iterator.next());
    taking = got.catch(() => undefined);
    return got;
  };
  const one = async (piece: Piece) => {
    let reason = "";
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (fatal || run.stopped?.()) return;
      let outcome: Outcome;
      try {
        outcome = await wait(piece, await send(piece));
      } catch (e) {
        outcome = { ok: false, reason: e instanceof Error ? e.message : String(e) };
      }
      if (outcome.ok) {
        result.lines += outcome.lines;
        return;
      }
      reason = outcome.reason;
      if (isFatal(reason)) {
        fatal ??= new CloudAiRefused(explainAiFailure(reason));
        return;
      }
    }
    if (!run.stopped?.()) result.failed.push({ index: piece.index, startMs: piece.startMs, reason });
  };
  const worker = async () => {
    for (;;) {
      if (fatal || run.stopped?.()) return;
      const item = await next();
      if (item.done) return;
      await one(item.value);
      done += 1;
      run.onProgress?.(done, Math.max(done, total()));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  if (fatal) throw fatal;
  return result;
}

/** What a run that lost some pieces says, or null when every piece made it. */
export function describeFailures(result: CloudResult, total: number): string | null {
  if (!result.failed.length) return null;
  const n = result.failed.length;
  const first = explainAiFailure(result.failed[0]!.reason);
  const stretch = n === 1 ? "1 stretch" : `${n} stretches`;
  return `Cloud AI could not transcribe ${stretch} of ${total}, so the transcript has gaps there. ${first}`;
}
