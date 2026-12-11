import { describe, expect, it } from "vitest";
import type { AppEvent, Brief, FolderMeeting, Review, SegmentView } from "../generated/client";
import { fakeWorkspace, meeting } from "../test/workspace";
import {
  attitudeOf,
  attitudeSignals,
  briefReady,
  callsForRun,
  callsToRead,
  candidateOf,
  EMPTY_BRIEF,
  fallbackReason,
  guessCandidate,
  hash64,
  lensKey,
  rankReviews,
  reportKey,
  runLensWithCloudAi,
  type LensCall,
} from "./lens";

const brief: Brief = {
  role: "Backend engineer",
  needs: "Distributed systems",
  lookFor: "Clear reasoning",
  questions: ["Consensus"],
  criteria: [
    { name: "Systems", weight: 3 },
    { name: "Communication", weight: 1 },
  ],
};

const seg = (seq: number, speaker: string, name: string, text: string): SegmentView => ({ seq, speaker, name, text, startMs: seq * 10_000, endMs: seq * 10_000 + 5_000, edited: false });

/** An interview: the recorder asks, Eve answers. */
const interview: SegmentView[] = [
  seg(0, "you", "", "How would you design leader election?"),
  seg(1, "others", "Eve", "I would use Raft with randomized timeouts so that two nodes rarely start an election at once."),
  seg(2, "you", "", "What about split brain?"),
  seg(3, "others", "Eve", "A majority quorum prevents two leaders, because two majorities always share a node."),
];

const item = (id: string, title: string, over: Partial<FolderMeeting> = {}): FolderMeeting => ({
  meeting: meeting({ id, title, segments: 4, words: 40, nextSeq: 4 }),
  addedBy: "bob",
  addedAt: "1",
  candidate: "",
  interviewers: [],
  rolesBy: "",
  rolesAt: "0",
  ...over,
});

const review = (meetingId: string, over: Partial<Review> = {}): Review => ({
  meetingId,
  key: "k",
  candidate: "Eve",
  name: "Eve",
  model: "local",
  overall: 70,
  attitude: { score: 60, note: "" },
  knowledge: 70,
  answers: [],
  criteria: [],
  risk: "",
  summary: "",
  updatedBy: "bob",
  updatedAt: "1",
  ...over,
});

describe("the brief and keys", () => {
  it("is ready with a role and anything to judge by", () => {
    expect(briefReady(EMPTY_BRIEF)).toBe(false);
    expect(briefReady({ ...EMPTY_BRIEF, role: "Engineer" })).toBe(false);
    expect(briefReady({ ...EMPTY_BRIEF, role: "Engineer", needs: "Go" })).toBe(true);
    expect(briefReady({ ...EMPTY_BRIEF, role: "  ", needs: "Go" })).toBe(false);
  });

  it("hashes the same brief the same way, and a changed one differently", () => {
    expect(hash64("")).toBe("cbf29ce484222325");
    const m = meeting();
    const k = lensKey(brief, "Eve", m);
    expect(k).toMatch(/^v1-[0-9a-f]{16}$/);
    expect(lensKey({ ...brief, role: " Backend engineer " }, "Eve", m)).toBe(k);
    expect(lensKey({ ...brief, role: "Frontend" }, "Eve", m)).not.toBe(k);
    expect(lensKey(brief, "Sam", m)).not.toBe(k);
    expect(lensKey(brief, "Eve", { ...m, words: m.words + 1 })).not.toBe(k);
    const a = reportKey(brief, [
      { meetingId: "a", key: "1" },
      { meetingId: "b", key: "2" },
    ]);
    expect(
      reportKey(brief, [
        { meetingId: "b", key: "2" },
        { meetingId: "a", key: "1" },
      ]),
    ).toBe(a);
  });
});

describe("who the candidate is", () => {
  it("is who talks most, not the recorder and not a member", () => {
    const g = guessCandidate(interview, ["Bob"]);
    expect(g).toMatchObject({ label: "Eve", ambiguous: false });
    expect(guessCandidate(interview, ["Eve"]).ambiguous).toBe(true);
    expect(guessCandidate([seg(0, "you", "", "Hello")], []).label).toBeNull();
  });

  it("asks to pick when the runner-up talks nearly as much, or only the mixed channel is left", () => {
    const close = [...interview, ...interview.filter((s) => s.name === "Eve").map((s, i) => ({ ...s, seq: 10 + i, name: "Sam" }))];
    expect(guessCandidate(close, []).ambiguous).toBe(true);
    expect(guessCandidate([seg(0, "others", "", "Many words said here by several people")], []).ambiguous).toBe(true);
  });

  it("takes the picked candidate over the guess, and throws when nobody but the recorder speaks", () => {
    const call: LensCall = { item: item("aa11", "Eve"), candidate: null };
    expect(candidateOf(call, interview)).toEqual({ label: "Eve", name: "Eve" });
    expect(candidateOf({ ...call, candidate: "others" }, interview)).toEqual({ label: "others", name: "Others" });
    expect(() => candidateOf(call, [seg(0, "you", "", "Hello")])).toThrow(/nobody but the recorder/);
  });
});

describe("attitude", () => {
  it("reads talk share, answer length and fillers, with or without tone", () => {
    const sig = attitudeSignals(interview, "Eve", null);
    expect(sig.tone).toBeNull();
    expect(sig.talkShare).toBeGreaterThan(0.6);
    expect(sig.wordsPerTurn).toBeGreaterThan(10);
    const plain = attitudeOf(sig);
    expect(plain.note).toMatch(/Tone not read/);
    const happy = attitudeOf(attitudeSignals(interview, "Eve", [{ joy: 0.9 }, { approval: 0.8 }]));
    const nervous = attitudeOf(attitudeSignals(interview, "Eve", [{ nervousness: 0.9 }, { fear: 0.8 }]));
    expect(happy.score).toBeGreaterThan(plain.score);
    expect(nervous.score).toBeLessThan(plain.score);
    expect(happy.note).toMatch(/100% positive/);
  });
});

describe("the comparison", () => {
  it("ranks by overall, then knowledge, attitude and name, as the contract", () => {
    const ranked = rankReviews([
      review("a", { name: "Sam", overall: 70, knowledge: 60 }),
      review("b", { name: "Eve", overall: 70, knowledge: 80 }),
      review("c", { name: "Alex", overall: 90 }),
    ]);
    expect(ranked.map((r) => r.meetingId)).toEqual(["c", "b", "a"]);
  });

  it("says why the top score stands when no model did", () => {
    expect(fallbackReason([])).toBe("");
    expect(fallbackReason([{ name: "Eve", overall: 80 }])).toMatch(/only candidate/);
    expect(fallbackReason([{ name: "Eve", overall: 80 }, { name: "Sam", overall: 60 }])).toMatch(/Eve has the highest overall score \(80\/100, next Sam at 60\/100\)/);
  });
});

describe("which calls a run reads", () => {
  const calls: LensCall[] = [
    { item: item("aa11", "Eve"), candidate: null },
    { item: item("bb22", "Sam"), candidate: "Sam" },
  ];
  it("reads calls with no review or a stale one; `force` all; `only` just that one", () => {
    const current = review("aa11", { key: lensKey(brief, "Eve", calls[0]!.item.meeting) });
    expect(callsToRead(brief, calls, [current]).map((c) => c.item.meeting.id)).toEqual(["bb22"]);
    // A call left to the guess keeps the candidate its review guessed.
    expect(callsToRead({ ...brief, role: "Other" }, calls, [current]).map((c) => c.item.meeting.id)).toEqual(["aa11", "bb22"]);
    expect(callsToRead(brief, calls, [current], true)).toHaveLength(2);
    expect(callsForRun(brief, calls, [current], false, "aa11").map((c) => c.item.meeting.id)).toEqual(["aa11"]);
  });
});

describe("a Cloud AI run", () => {
  it("asks the contract per call, waits for each review, then for the comparison", async () => {
    const fake = fakeWorkspace({
      reviewWithAi: (args) => {
        setTimeout(() => fake.emit({ kind: "LensChanged", data: { folderId: "f1", meetingId: args.meetingId as string } } as AppEvent), 0);
        return null;
      },
      lensReviews: () => [review("aa11")],
      rankWithAi: () => {
        setTimeout(() => fake.emit({ kind: "LensChanged", data: { folderId: "f1", meetingId: "" } } as AppEvent), 0);
        return null;
      },
    });
    const outcome = await runLensWithCloudAi({
      folderId: "f1",
      brief,
      calls: [{ item: item("aa11", "Eve"), candidate: "Eve" }],
      reviews: [],
      readTranscript: async () => interview,
      act: fake.workspace.act,
      subscribe: fake.workspace.subscribe,
      model: "z-ai/glm-5.3-flash",
      waitMs: 1_000,
    });
    expect(outcome).toEqual({ read: 1, cached: 0, failed: [], compared: true });
    const asked = fake.sent.find((s) => s.method === "reviewWithAi")!.args;
    expect(asked).toMatchObject({ folderId: "f1", meetingId: "aa11", candidate: "Eve", model: "z-ai/glm-5.3-flash" });
  });

  it("sends one call at a time: the next only after the last one's answer or failure", async () => {
    let inFlight = 0;
    let most = 0;
    const order: string[] = [];
    const fake = fakeWorkspace({
      reviewWithAi: (args) => {
        const id = args.meetingId as string;
        order.push(`ask ${id}`);
        inFlight += 1;
        most = Math.max(most, inFlight);
        setTimeout(() => {
          inFlight -= 1;
          order.push(`answer ${id}`);
          if (id === "bb22") fake.emit({ kind: "AiFailed", data: { method: "aiReview", reason: "x", code: "not_approved", fatal: true, meetingId: id, folderId: "f1" } } as AppEvent);
          else fake.emit({ kind: "LensChanged", data: { folderId: "f1", meetingId: id } } as AppEvent);
        }, 5);
        return null;
      },
      lensReviews: () => [review("aa11"), review("cc33")],
      rankWithAi: () => {
        setTimeout(() => fake.emit({ kind: "LensChanged", data: { folderId: "f1", meetingId: "" } } as AppEvent), 0);
        return null;
      },
    });
    const progress: number[] = [];
    const outcome = await runLensWithCloudAi({
      folderId: "f1",
      brief,
      calls: [
        { item: item("aa11", "Eve"), candidate: "Eve" },
        { item: item("bb22", "Eve"), candidate: "Eve" },
        { item: item("cc33", "Eve"), candidate: "Eve" },
      ],
      reviews: [],
      readTranscript: async () => interview,
      act: fake.workspace.act,
      subscribe: fake.workspace.subscribe,
      model: "m",
      waitMs: 1_000,
      onProgress: (p) => progress.push(p.done),
    });
    expect(most).toBe(1);
    expect(order).toEqual(["ask aa11", "answer aa11", "ask bb22", "answer bb22", "ask cc33", "answer cc33"]);
    expect(outcome.read).toBe(2);
    expect(outcome.failed).toEqual([{ meetingId: "bb22", title: expect.any(String), reason: expect.stringMatching(/isn't turned on for this workspace/) }]);
    // Whole calls only: the bar never goes back.
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.every((d) => Number.isInteger(d))).toBe(true);
  });

  it("tells a failed comparison apart from the calls, and keeps the scores' order", async () => {
    const fake = fakeWorkspace({
      reviewWithAi: (args) => {
        setTimeout(() => fake.emit({ kind: "LensChanged", data: { folderId: "f1", meetingId: args.meetingId as string } } as AppEvent), 0);
        return null;
      },
      lensReviews: () => [review("aa11")],
      rankWithAi: () => {
        setTimeout(() => fake.emit({ kind: "AiFailed", data: { method: "aiRank", reason: "x", code: "not_approved", fatal: true, meetingId: "", folderId: "f1" } } as AppEvent), 0);
        return null;
      },
      saveReport: (args) => ({ ...(args.report as object), order: [], updatedBy: "bob", updatedAt: "1" }),
    });
    const outcome = await runLensWithCloudAi({
      folderId: "f1",
      brief,
      calls: [{ item: item("aa11", "Eve"), candidate: "Eve" }],
      reviews: [],
      readTranscript: async () => interview,
      act: fake.workspace.act,
      subscribe: fake.workspace.subscribe,
      model: "z-ai/glm-5.3-flash",
      waitMs: 1_000,
    });
    expect(outcome).toEqual({ read: 1, cached: 0, failed: [], compared: true, uncompared: expect.stringMatching(/isn't turned on for this workspace/) });
  });

  it("puts a refused request in words and falls back to the scores' order", async () => {
    const fake = fakeWorkspace({
      reviewWithAi: () => {
        setTimeout(() => fake.emit({ kind: "ActionFailed", data: { method: "aiReview", reason: JSON.stringify({ code: "CloudAi", fields: { code: "not_approved", fatal: true, message: "node words" } }) } } as AppEvent), 0);
        return null;
      },
      lensReviews: () => [],
      rankWithAi: () => {
        // Failed after Cloud AI took it.
        setTimeout(() => fake.emit({ kind: "AiFailed", data: { method: "aiRank", reason: "x", code: "not_approved", fatal: true, meetingId: "", folderId: "f1" } } as AppEvent), 0);
        return null;
      },
      saveReport: (args) => ({ ...(args.report as object), order: [], updatedBy: "bob", updatedAt: "1" }),
    });
    const outcome = await runLensWithCloudAi({
      folderId: "f1",
      brief,
      calls: [{ item: item("aa11", "Eve"), candidate: "Eve" }],
      reviews: [review("bb22")],
      readTranscript: async () => interview,
      act: fake.workspace.act,
      subscribe: fake.workspace.subscribe,
      model: "z-ai/glm-5.3-flash",
      waitMs: 1_000,
    });
    expect(outcome.read).toBe(0);
    expect(outcome.failed[0]).toMatchObject({ meetingId: "aa11", reason: expect.stringMatching(/isn't turned on for this workspace/) });
    await expect(
      runLensWithCloudAi({ folderId: "f1", brief, calls: [], reviews: [], readTranscript: async () => [], act: fake.workspace.act, subscribe: undefined, model: "m", waitMs: 1 }),
    ).rejects.toThrow(/can't hear the workspace's events/);
  });
});
