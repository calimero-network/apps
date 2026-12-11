import { describe, expect, it } from "vitest";
import {
  CONCURRENCY,
  CloudQueue,
  MAX_TRIES,
  MAX_WAITING_CHARS,
  type CloudNode,
  type CloudState,
  type CloudStore,
  type LivePiece,
  type PieceView,
} from "./cloudLive";

function memoryStore() {
  const audio = new Map<number, string>();
  const box = { state: null as CloudState | null };
  const store: CloudStore = {
    load: async () => structuredClone(box.state),
    save: async (s) => {
      box.state = structuredClone(s);
    },
    putAudio: async (i, a) => void audio.set(i, a),
    getAudio: async (i) => audio.get(i) ?? null,
    dropAudio: async (i) => void audio.delete(i),
  };
  return { store, audio, box };
}

type Sent = { index: number; startMs: number; mime: string; audio: string; language: string; speaker: string };

/** A contract: pieces sent are `sent` until the test lands or fails them. */
/** A contract refusal as mero-js throws it: `appCode` and `fields`. */
const appError = (appCode: string, fields: Record<string, unknown>) => Object.assign(new Error(appCode), { appCode, fields });

class FakeContract implements CloudNode {
  sent: Sent[] = [];
  views = new Map<number, PieceView>();
  landedPieces: LivePiece[] = [];
  refuse: Error | null = null;
  offline = 0;
  private n = 0;

  async send(_s: Readonly<CloudState>, p: Sent): Promise<string> {
    if (this.offline > 0) {
      this.offline -= 1;
      throw new Error("offline");
    }
    if (this.refuse) throw this.refuse;
    const old = this.views.get(p.index);
    if (old?.status === "sent") throw appError("PieceTaken", { status: "sent", actionId: old.actionId, message: "this piece is being transcribed" });
    this.sent.push(p);
    const actionId = `a.${++this.n}`;
    this.views.set(p.index, { index: p.index, status: "sent", reason: "", code: "", fatal: false, lines: 0, actionId });
    return actionId;
  }
  async read(_s: Readonly<CloudState>, from: number): Promise<PieceView[]> {
    return [...this.views.values()].filter((v) => v.index >= from).sort((a, b) => a.index - b.index);
  }
  async landed(_s: Readonly<CloudState>, p: Readonly<LivePiece>): Promise<void> {
    this.landedPieces.push({ ...p });
  }
  inFlight(): number {
    return [...this.views.values()].filter((v) => v.status === "sent").length;
  }
  land(index: number, lines = 1) {
    const v = this.views.get(index)!;
    this.views.set(index, { ...v, status: "done", lines });
  }
  fail(index: number, code: string, fatal = false) {
    const v = this.views.get(index)!;
    this.views.set(index, { ...v, status: "failed", reason: "node words", code, fatal });
  }
}

const clock = () => {
  const c = { t: 1_000_000, now: () => c.t };
  return c;
};

const piece = (i: number, speaker: "you" | "others" = "others") => ({
  speaker,
  startMs: i * 10_000,
  endMs: i * 10_000 + 5_000,
  mime: "audio/ogg",
  audio: `AUDIO${i}`,
  startedAt: 42,
});

async function started(node = new FakeContract(), c = clock()) {
  const m = memoryStore();
  const q = await CloudQueue.start({ appId: "app1", meetingId: "m1", startedAt: 0, language: "en" }, m.store, node, c.now);
  return { q, node, c, ...m };
}

describe("live Cloud AI pieces", () => {
  it("numbers pieces as they come and sends them in order with where they start, the language and who spoke", async () => {
    const { q, node, box } = await started();
    expect(await q.add(piece(0, "others"))).toBe(0);
    expect(await q.add(piece(1, "you"))).toBe(1);
    await q.pump();
    expect(node.sent.map((s) => [s.index, s.startMs, s.speaker, s.language, s.mime, s.audio])).toEqual([
      [0, 0, "others", "en", "audio/ogg", "AUDIO0"],
      [1, 10_000, "you", "en", "audio/ogg", "AUDIO1"],
    ]);
    expect(box.state!.startedAt).toBe(42);
    expect(q.nextSeq).toBe(200);
  });

  it(`keeps at most ${CONCURRENCY} pieces out with Cloud AI`, async () => {
    const { q, node, c } = await started();
    for (let i = 0; i < 6; i++) await q.add(piece(i));
    await q.pump();
    expect(node.sent.map((s) => s.index)).toEqual([0, 1, 2]);
    expect(node.inFlight()).toBe(CONCURRENCY);
    node.land(0, 2);
    c.t += 5_000;
    await q.pump();
    expect(node.sent.map((s) => s.index)).toEqual([0, 1, 2, 3]);
    expect(node.landedPieces.map((p) => [p.index, p.lines])).toEqual([[0, 2]]);
    expect(q.snapshot.lines).toBe(2);
  });

  it("names a piece's lines once they land, then forgets the piece and its audio", async () => {
    const { q, node, c, audio } = await started();
    await q.add(piece(0, "you"));
    await q.pump();
    node.land(0, 3);
    c.t += 5_000;
    await q.pump();
    expect(node.landedPieces).toMatchObject([{ index: 0, speaker: "you", lines: 3 }]);
    expect(q.settled).toBe(true);
    expect(audio.size).toBe(0);
  });

  it(`sends a piece again only after it failed, at most ${MAX_TRIES} times in all`, async () => {
    const { q, node, c } = await started();
    await q.add(piece(0));
    await q.pump();
    // Still out: never sent again, however often it pumps.
    for (let i = 0; i < 3; i++) {
      c.t += 5_000;
      await q.pump();
    }
    expect(node.sent).toHaveLength(1);
    for (let i = 1; i < MAX_TRIES; i++) {
      node.fail(0, "timed_out");
      c.t += 5_000;
      await q.pump();
      expect(node.sent).toHaveLength(i + 1);
    }
    node.fail(0, "timed_out");
    c.t += 5_000;
    await q.pump();
    expect(node.sent).toHaveLength(MAX_TRIES);
    expect(q.settled).toBe(true);
    expect(q.snapshot.lost).toBe(1);
  });

  it("stops for the call on a refusal no retry fixes, drops what waits, and takes no more", async () => {
    const { q, node, c } = await started();
    for (let i = 0; i < 5; i++) await q.add(piece(i));
    await q.pump();
    node.fail(1, "not_approved", true);
    c.t += 5_000;
    await q.pump();
    expect(q.snapshot.stopped).toBe("Cloud AI isn't turned on for this workspace, so nothing was sent.");
    expect(node.sent).toHaveLength(3);
    // Pieces 3 and 4 waited, piece 1 was refused: lost. Pieces 0 and 2 may still land.
    expect(q.snapshot.lost).toBe(3);
    expect(await q.add(piece(5))).toBe(-1);
    node.land(0);
    node.land(2);
    c.t += 5_000;
    await q.pump();
    expect(q.settled).toBe(true);
  });

  it("stops when transcribePiece itself is refused for the month's limit", async () => {
    const node = new FakeContract();
    node.refuse = appError("CloudAi", { code: "out_of_requests", fatal: true, message: "node words" });
    const { q } = await started(node);
    await q.add(piece(0));
    await q.add(piece(1));
    await q.pump();
    expect(q.snapshot.stopped).toBe("You have used this month's Cloud AI requests, so nothing was sent. The local models still work.");
    expect(q.snapshot.lost).toBe(2);
    expect(q.settled).toBe(true);
  });

  it("an unanswered send is checked before it goes again, after a backoff", async () => {
    const node = new FakeContract();
    node.offline = 1;
    const { q, c } = await started(node);
    await q.add(piece(0));
    await q.pump();
    expect(node.sent).toHaveLength(0);
    expect(q.snapshot.pieces[0]!.status).toBe("check");
    expect(q.snapshot.lastError).toBe("offline");
    c.t += 5_000;
    await q.pump();
    // Not in `transcribing`: it never got there, so it goes again (not counted twice).
    expect(node.sent).toHaveLength(1);
    expect(q.snapshot.pieces[0]).toMatchObject({ status: "sent", tries: 1 });
  });

  it("drops a piece rather than keep too much audio waiting", async () => {
    const { q } = await started();
    expect(await q.add({ ...piece(0), audio: "x".repeat(MAX_WAITING_CHARS) })).toBe(0);
    expect(await q.add(piece(1))).toBe(-1);
    expect(q.snapshot.lost).toBe(1);
    expect(q.snapshot.nextIndex).toBe(2);
  });

  it("carries on after a restart with the pieces it kept", async () => {
    const node = new FakeContract();
    const c = clock();
    const { q, store } = await started(node, c);
    for (let i = 0; i < 4; i++) await q.add(piece(i));
    await q.pump();
    // The worker stops; a new one restores the queue from storage.
    const back = (await CloudQueue.restore(store, node, c.now))!;
    expect(back.snapshot.pieces.map((p) => p.status)).toEqual(["sent", "sent", "sent", "waiting"]);
    node.land(0);
    c.t += 5_000;
    await back.pump();
    expect(node.sent.map((s) => s.index)).toEqual([0, 1, 2, 3]);
    expect(node.sent[3]!.audio).toBe("AUDIO3");
  });

  it("drain waits for the pieces out, and counts what never lands as lost", async () => {
    const { q, node, c } = await started();
    await q.add(piece(0));
    await q.add(piece(1));
    await q.pump();
    let slept = 0;
    const done = await q.drain(10_000, async (ms) => {
      slept += 1;
      c.t += ms;
      if (slept === 1) node.land(0);
    });
    expect(done).toBe(false);
    expect(node.landedPieces.map((p) => p.index)).toEqual([0]);
    expect(q.snapshot.lost).toBe(1);
    expect(q.settled).toBe(true);
  });
});

describe("Cloud AI refusals", () => {
  it("a send refused with a code the contract does not call fatal is retried, not a stop", async () => {
    const node = new FakeContract();
    node.refuse = appError("CloudAi", { code: "request_too_large", fatal: false, message: "node words" });
    const { q } = await started(node);
    await q.add(piece(0));
    await q.pump();
    expect(q.snapshot.stopped).toBeNull();
    expect(q.snapshot.pieces[0]!.status).toBe("check");
  });

  it("a piece out of tries at the contract is lost, not sent again", async () => {
    const node = new FakeContract();
    node.refuse = appError("PieceTaken", { status: "failed", actionId: "a.9", message: "this piece was sent 3 times already" });
    const { q } = await started(node);
    await q.add(piece(0));
    await q.pump();
    expect(q.snapshot.lost).toBe(1);
    expect(q.settled).toBe(true);
  });
});
