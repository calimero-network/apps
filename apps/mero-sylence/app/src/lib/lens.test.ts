import { describe, expect, it, vi } from "vitest";
import type { AppEvent, Brief, FolderMeeting, Review, SegmentView } from "../generated/client";
import { fakeWorkspace, meeting } from "../test/workspace";
import {
  attitudeOf,
  attitudeSignals,
  briefReady,
  callsForRun,
  callsToRead,
  candidateOf,
  confidence,
  draftFromGrades,
  EMPTY_BRIEF,
  fallbackReason,
  guessCandidate,
  hash64,
  lensKey,
  objectIn,
  pairQuestions,
  parseGrade,
  parsePairs,
  parseRank,
  pickPairs,
  rankReviews,
  reportKey,
  runLensLocally,
  runLensWithCloudAi,
  scoreOf,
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

describe("questions and grades", () => {
  it("pairs each question with the candidate's answer from the turns", () => {
    expect(pairQuestions(interview, "Eve")).toEqual([
      { question: "How would you design leader election?", q: 0, a: [1] },
      { question: "What about split brain?", q: 2, a: [3] },
    ]);
    // Small talk (under 8 words) is dropped.
    expect(pairQuestions([seg(0, "you", "", "How are you?"), seg(1, "others", "Eve", "Fine, thanks.")], "Eve")).toEqual([]);
  });

  it("keeps the longest answers, back in call order", () => {
    const pairs = [
      { question: "a", q: 0, a: [1] },
      { question: "b", q: 2, a: [3, 4, 5] },
      { question: "c", q: 6, a: [7, 8] },
    ];
    expect(pickPairs(pairs, 2).map((p) => p.question)).toEqual(["b", "c"]);
  });

  it("reads the model's pairs, keeping only real lines by the right people", () => {
    const answer = 'Sure! {"pairs": [{"question": "Leader election", "q": 0, "a": [1, 2]}, {"question": "x", "q": 1, "a": [3]}, {"q": 99, "a": [1]}]}';
    expect(parsePairs(answer, interview, "Eve")).toEqual([{ question: "Leader election", q: 0, a: [1] }]);
    expect(parsePairs("no json here", interview, "Eve")).toBeNull();
  });

  it("reads near-JSON: fences, think blocks, single quotes, trailing commas and a cut-off end", () => {
    expect(objectIn("<think>hmm</think>```json\n{\"a\": 1,}\n```")).toEqual({ a: 1 });
    expect(objectIn("{'a': 'b'}")).toEqual({ a: "b" });
    expect(objectIn('{"a": [1, 2')).toEqual({ a: [1, 2] });
    expect(objectIn("nothing")).toBeNull();
  });

  it("reads scores in any shape as 0–100", () => {
    expect(scoreOf(4)).toBe(80);
    expect(scoreOf("4.5")).toBe(90);
    expect(scoreOf("8/10")).toBe(80);
    expect(scoreOf("75%")).toBe(75);
    expect(scoreOf(75)).toBe(75);
    expect(scoreOf({ score: 5 } as never)).toBe(100);
    expect(scoreOf(120)).toBeNull();
    expect(scoreOf("great")).toBeNull();
  });

  it("is as sure of a grade as its evidence: kept, dropped or none (as the contract)", () => {
    expect(confidence(1, 0)).toBe(100);
    expect(confidence(0, 0)).toBe(50);
    expect(confidence(0, 1)).toBe(17);
    expect(confidence(1, 1)).toBe(70);
    const pair = { question: "Leader election", q: 0, a: [1] };
    const kept = parseGrade('{"score": 4, "line": 1, "evidence": "Raft with randomized timeouts", "reason": "Right", "criteria": {"systems": 5}}', brief, pair, interview);
    expect(kept).toEqual({
      score: 80,
      note: "Right",
      quote: { seq: 1, startMs: 10_000, text: "Raft with randomized timeouts" },
      confidence: 100,
      criteria: [{ name: "Systems", score: 100 }],
    });
    // A quote from a line that isn't the answer is dropped, and the grade is less sure.
    const dropped = parseGrade('{"score": 4, "line": 0, "evidence": "leader election", "reason": ""}', brief, pair, interview);
    expect(dropped?.quote).toBeNull();
    expect(dropped?.confidence).toBe(17);
    expect(parseGrade('{"score": 4, "reason": ""}', brief, pair, interview)?.confidence).toBe(50);
    expect(parseGrade('{"reason": "no score"}', brief, pair, interview)).toBeNull();
  });

  it("turns the grades into a review draft, each criterion the mean of the grades that scored it", () => {
    const pairs = [
      { question: "Leader election", q: 0, a: [1] },
      { question: "Split brain", q: 2, a: [3] },
    ];
    const g = (score: number, systems: number) => ({ score, note: "", quote: null, confidence: 50, criteria: [{ name: "Systems", score: systems }] });
    const draft = draftFromGrades(pairs, [g(90, 80), g(70, 60)], brief, { score: 60, note: "calm" });
    expect(draft.answers.map((a) => [a.question, a.score, a.confidence])).toEqual([
      ["Leader election", 90, 50],
      ["Split brain", 70, 50],
    ]);
    expect(draft.criteria).toEqual([{ name: "Systems", score: 70, note: "From 2 answers." }]);
    expect(draft.summary).toMatch(/strongest on “Leader election” \(90\/100\), weakest on “Split brain” \(70\/100\)/);
    expect(draftFromGrades(pairs, [null, null], brief, null).summary).toBe("No answer to a question could be graded.");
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

  it("reads the best fit and each risk by tag or name", () => {
    const ranked = [{ name: "Eve" }, { name: "Sam" }];
    expect(parseRank('{"best": "C2", "reason": "Deeper", "risks": {"C1": "Ops", "Sam": "Scale"}}', ranked)).toEqual({ best: 1, reason: "Deeper", risks: ["Ops", "Scale"] });
    expect(parseRank('{"best": "Eve", "risks": [{"candidate": "C2", "risk": "r"}]}', ranked)).toEqual({ best: 0, reason: "", risks: ["", "r"] });
    expect(parseRank("no", ranked)).toEqual({ best: null, reason: "", risks: ["", ""] });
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

/** A local writer: the pairs, each grade, then the comparison, by what the prompt asks. */
function localWriter() {
  return vi.fn(async (messages: { role: string; content: string }[]) => {
    const system = messages[0]!.content;
    if (system.includes("List every real question")) return '{"pairs": [{"question": "Leader election", "q": 0, "a": [1]}, {"question": "Split brain", "q": 2, "a": [3]}]}';
    if (system.includes("grade one interview answer")) {
      const user = messages[1]!.content;
      return user.includes("split brain") ? '{"score": 3, "line": 3, "evidence": "majority quorum", "reason": "Right idea"}' : '{"score": 5, "line": 1, "evidence": "Raft", "reason": "Correct", "criteria": {"Systems": 4}}';
    }
    return '{"best": "C1", "reason": "Deepest answers.", "risks": {"C1": "Little on operations"}}';
  });
}

describe("a local run", () => {
  it("grades each call, saves its review with the evidence's confidence, then saves the comparison", async () => {
    const saved: Record<string, unknown>[] = [];
    const fake = fakeWorkspace({
      saveReview: (args) => {
        saved.push(args);
        return review(args.meetingId as string, { key: (args.review as { key: string }).key, overall: 80 });
      },
      saveReport: (args) => ({ ...(args.report as object), order: ["aa11"], updatedBy: "bob", updatedAt: "1" }),
    });
    const generate = localWriter();
    const progress = vi.fn();
    const outcome = await runLensLocally({
      folderId: "f1",
      brief,
      calls: [{ item: item("aa11", "Eve, round 1"), candidate: null }],
      reviews: [],
      readTranscript: async () => interview,
      act: fake.workspace.act,
      generate,
      model: "local",
      onProgress: progress,
    });
    expect(outcome).toEqual({ read: 1, cached: 0, failed: [], compared: true });
    const sent = saved[0]!.review as { candidate: string; answers: { question: string; score: number; confidence: number; quotes: unknown[] }[]; criteria: unknown[]; attitude: unknown };
    expect(sent.candidate).toBe("Eve");
    expect(sent.answers.map((a) => [a.question, a.score, a.confidence, a.quotes.length])).toEqual([
      ["Leader election", 100, 100, 1],
      ["Split brain", 60, 100, 1],
    ]);
    expect(sent.criteria).toEqual([{ name: "Systems", score: 80, note: "From 1 answer." }]);
    expect(sent.attitude).toMatchObject({ score: expect.any(Number) });
    const report = fake.sent.find((s) => s.method === "saveReport")!.args.report as { best: string; reason: string; risks: unknown[] };
    expect(report).toMatchObject({ best: "aa11", reason: "Deepest answers.", risks: [{ meetingId: "aa11", text: "Little on operations" }] });
    expect(progress).toHaveBeenLastCalledWith({ done: 2, of: 2, step: "Done" });
  });

  it("reports a call it couldn't read and still compares the others", async () => {
    const fake = fakeWorkspace({
      saveReview: (args) => review(args.meetingId as string),
      saveReport: (args) => ({ ...(args.report as object), order: [], updatedBy: "bob", updatedAt: "1" }),
    });
    const outcome = await runLensLocally({
      folderId: "f1",
      brief,
      calls: [
        { item: item("aa11", "Eve"), candidate: null },
        { item: item("bb22", "Silent"), candidate: null },
      ],
      reviews: [],
      readTranscript: async (id) => (id === "aa11" ? interview : [seg(0, "you", "", "Hello?")]),
      act: fake.workspace.act,
      generate: localWriter(),
      model: "local",
    });
    expect(outcome.read).toBe(1);
    expect(outcome.failed).toEqual([{ meetingId: "bb22", title: "Silent", reason: "nobody but the recorder speaks in this call" }]);
    expect(outcome.compared).toBe(true);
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
