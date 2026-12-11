import { afterEach, describe, expect, it, vi } from "vitest";
import type { PieceView } from "../generated/client";
import type { Piece } from "./cloudPieces";
import { CLOUD_AI_DEADLINE_MS } from "../../../extension/src/lib/cloudAi";
import { CloudAiRefused, describeFailures, PIECE_TIMEOUT_MS, PieceTracker, sendPieces, type Outcome } from "./cloudTranscribe";

const retry = (code: string): Outcome => ({ ok: false, failure: { code, fatal: false } });
const fatal = (code: string): Outcome => ({ ok: false, failure: { code, fatal: true } });
/** A contract refusal as mero-js throws it: `appCode` and `fields`. */
const appError = (appCode: string, fields: Record<string, unknown>) => Object.assign(new Error(appCode), { appCode, fields });

afterEach(() => {
  vi.useRealTimers();
});

const piece = (index: number): Piece => ({ index, startMs: index * 30_000, endMs: index * 30_000 + 30_000, mime: "audio/ogg", bytes: new Uint8Array(4) });
const pieces = (n: number) => Array.from({ length: n }, (_, i) => piece(i));
const tick = () => new Promise((r) => setTimeout(r, 1));

describe("sendPieces", () => {
  it("keeps at most three pieces in flight and counts each as it settles", async () => {
    let inFlight = 0;
    let most = 0;
    const progress: [number, number][] = [];
    const result = await sendPieces(
      pieces(10),
      () => 10,
      async (p) => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        return `a.${p.index}`;
      },
      async () => {
        await tick();
        inFlight -= 1;
        return { ok: true, lines: 2 };
      },
      { onProgress: (d, t) => progress.push([d, t]) },
    );
    expect(most).toBe(3);
    expect(result).toEqual({ lines: 20, failed: [] });
    expect(progress.map(([d]) => d)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(progress.every(([, t]) => t === 10)).toBe(true);
  });

  it("sends a failed piece again twice, then reports it and goes on", async () => {
    const sent: number[] = [];
    const result = await sendPieces(
      pieces(3),
      () => 3,
      async (p) => {
        sent.push(p.index);
        return `a.${sent.length}`;
      },
      async (p): Promise<Outcome> => (p.index === 1 ? retry("provider_error") : { ok: true, lines: 1 }),
      { concurrency: 1 },
    );
    expect(sent).toEqual([0, 1, 1, 1, 2]);
    expect(result.lines).toBe(2);
    expect(result.failed).toEqual([{ index: 1, startMs: 30_000, failure: { code: "provider_error", fatal: false } }]);
    expect(describeFailures(result, 3)).toBe(
      "Cloud AI could not transcribe 1 stretch of 3, so the transcript has gaps there. Cloud AI couldn't answer this time, so nothing was saved. Try again.",
    );
  });

  it("counts a piece that lands on a retry, and a send that throws as a failure", async () => {
    let tries = 0;
    const result = await sendPieces(
      pieces(1),
      () => 1,
      async () => {
        tries += 1;
        if (tries === 1) throw new Error("network down");
        return `a.${tries}`;
      },
      async () => ({ ok: true, lines: 3 }),
    );
    expect(tries).toBe(2);
    expect(result).toEqual({ lines: 3, failed: [] });
  });

  it("stops on the first failure the contract calls fatal: no further piece is sent", async () => {
    const sent: number[] = [];
    const run = sendPieces(
      pieces(20),
      () => 20,
      async (p) => {
        sent.push(p.index);
        return `a.${p.index}`;
      },
      async (p): Promise<Outcome> => (p.index === 0 ? fatal("over_monthly_limit") : { ok: true, lines: 1 }),
      { concurrency: 1 },
    );
    await expect(run).rejects.toBeInstanceOf(CloudAiRefused);
    await expect(run).rejects.toThrow(/used its Cloud AI allowance for the month/);
    expect(sent).toEqual([0]);
  });

  it("stops on a fatal refusal thrown by the send itself", async () => {
    const sent: number[] = [];
    const run = sendPieces(
      pieces(5),
      () => 5,
      async (p) => {
        sent.push(p.index);
        throw appError("CloudAi", { code: "out_of_requests", fatal: true, message: "node words" });
      },
      async () => ({ ok: true, lines: 1 }),
      { concurrency: 1 },
    );
    await expect(run).rejects.toThrow("You have used this month's Cloud AI requests, so nothing was sent. The local models still work.");
    expect(sent).toEqual([0]);
  });

  it("waits on the action that has a piece when a resend is refused as out or done, not as a failure", async () => {
    const waited: string[] = [];
    const result = await sendPieces(
      pieces(1),
      () => 1,
      async () => {
        if (waited.length === 0) return "a.first";
        throw appError("PieceTaken", { status: "sent", actionId: "a.first", message: "this piece is being transcribed" });
      },
      async (_p, actionId) => {
        waited.push(actionId);
        return waited.length === 1 ? retry("timed_out") : { ok: true, lines: 4 };
      },
    );
    expect(waited).toEqual(["a.first", "a.first"]);
    expect(result).toEqual({ lines: 4, failed: [] });
  });

  it("sends nothing more once stopped", async () => {
    let stop = false;
    const sent: number[] = [];
    await sendPieces(
      pieces(10),
      () => 10,
      async (p) => {
        sent.push(p.index);
        if (p.index === 1) stop = true;
        return `a.${p.index}`;
      },
      async () => retry("cancelled"),
      { stopped: () => stop, concurrency: 1 },
      // Piece 0 failed before the stop; piece 1, stopped mid-way, is not reported.
    ).then((r) => expect(r.failed.map((f) => f.index)).toEqual([0]));
    expect(sent).toEqual([0, 0, 0, 1]);
  });

  it("takes pieces made as they are needed, in order", async () => {
    const made: number[] = [];
    const source = (async function* () {
      for (let i = 0; i < 6; i++) {
        made.push(i);
        yield piece(i);
      }
    })();
    const order: number[] = [];
    await sendPieces(
      source,
      () => 6,
      async (p) => {
        order.push(p.index);
        return `a.${p.index}`;
      },
      async () => ({ ok: true, lines: 0 }),
    );
    expect(made).toEqual([0, 1, 2, 3, 4, 5]);
    expect([...order].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

const view = (index: number, actionId: string, status: string, over: Partial<PieceView> = {}): PieceView => ({
  index,
  startMs: index * 30_000,
  status,
  reason: "",
  code: "",
  fatal: false,
  lines: 0,
  actionId,
  ...over,
});

describe("PieceTracker", () => {
  it("settles a piece when transcribing shows it done for its action, reading from the lowest piece waited on", async () => {
    let state: PieceView[] = [view(3, "a.old", "failed", { code: "provider_error" }), view(4, "a.4", "sent")];
    const read = vi.fn(async (from: number) => state.filter((p) => p.index >= from));
    const t = new PieceTracker(read, { pollMs: 1_000_000 });
    const three = t.wait(3, "a.3");
    const four = t.wait(4, "a.4");
    await t.refresh();
    expect(read).toHaveBeenLastCalledWith(3);
    // An earlier try's failure is not this action's.
    state = [view(3, "a.3", "done", { lines: 7 }), view(4, "a.4", "failed", { reason: "node words", code: "not_approved", fatal: true })];
    await t.refresh();
    expect(await three).toEqual({ ok: true, lines: 7 });
    expect(await four).toEqual(fatal("not_approved"));
  });

  it("polls while it waits, and reads at once on news of the meeting's pieces", async () => {
    vi.useFakeTimers();
    let status = "sent";
    const read = vi.fn(async () => [view(0, "a.0", status, { lines: 1 })]);
    const t = new PieceTracker(read, { pollMs: 3_000 });
    const done = t.wait(0, "a.0");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(read).toHaveBeenCalledTimes(1);
    status = "done";
    t.onEvent({ kind: "PieceDone", data: { meetingId: "other", index: 0, lines: 1 } }, "m1");
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    t.onEvent({ kind: "PieceDone", data: { meetingId: "m1", index: 0, lines: 1 } }, "m1");
    expect(await done).toEqual({ ok: true, lines: 1 });
    // Nothing waited on: no more polling.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("settles a refused action from its ActionFailed, and a piece with no answer in time", async () => {
    vi.useFakeTimers();
    const t = new PieceTracker(async () => [], { pollMs: 1_000, timeoutMs: 5_000 });
    const refused = t.wait(0, "a.0");
    const silent = t.wait(1, "a.1");
    const reason = JSON.stringify({ code: "CloudAi", fields: { code: "no_access", fatal: true, message: "node words" } });
    t.onEvent({ kind: "ActionFailed", data: { actionId: "a.0", method: "aiTranscribe", reason } }, "m1");
    expect(await refused).toEqual(fatal("no_access"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await silent).toEqual(retry("timed_out"));
  });

  it("settles everything as cancelled when stopped", async () => {
    const t = new PieceTracker(async () => [], { pollMs: 1_000_000 });
    const w = t.wait(0, "a.0");
    t.stop();
    expect(await w).toEqual(retry("cancelled"));
  });
});


describe("the wait for a piece", () => {
  it("is Private Inference's own deadline, from the vendored ABI", () => {
    expect(PIECE_TIMEOUT_MS).toBe(CLOUD_AI_DEADLINE_MS);
  });
});
