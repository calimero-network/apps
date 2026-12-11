import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Brief, SegmentView } from "../generated/client";
import { attitudeOf, attitudeSignals, BRIEF_LIMITS, briefReady, fitLensLines, pairQuestions, rankReviews } from "./lens";
import { speakerKey } from "./transcript";

/**
 * The collection scenarios in `testdata/collections/scenarios/` through the
 * page's half of the lens, with no model: each call's questions and answers
 * are found from the turns, its lines fit the local model's budget, attitude
 * from talk stats alone puts a weak call below a strong one, and the answer
 * key ranks the calls as `expect.order` says. The contract's half is
 * `logic/tests/collection_scenarios.rs`.
 */

interface Call {
  id: string;
  title: string;
  candidate: string;
  tier: "strong" | "good" | "weak" | "tie";
  lines: { who: string; text: string }[];
  key: { attitude: number; answers: { question: string; score: number }[]; criteria: { name: string; score: number }[] };
}
interface Scenario {
  id: string;
  collection: string;
  brief: Brief;
  expect: { order: string[]; best: string; talkStatsSeparate?: boolean };
  calls: Call[];
}

const DIR = join(__dirname, "../../../testdata/collections/scenarios");
const scenarios: [string, Scenario][] = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => [f, JSON.parse(readFileSync(join(DIR, f), "utf8")) as Scenario]);

/** The candidate's speaker label: `you` when they recorded the call. */
const labelOf = (c: Call) => (c.lines[0]?.who === c.candidate ? "you" : speakerKey("others", c.candidate));

/** A call as the extension saves one: the first speaker recorded it (`you`). */
function segments(c: Call): SegmentView[] {
  const recorder = c.lines[0]?.who;
  return c.lines.map((l, i) => ({
    seq: i,
    startMs: i * 6_000,
    endMs: i * 6_000 + 5_500,
    speaker: l.who === recorder ? "you" : "others",
    name: l.who === recorder ? "" : l.who,
    text: l.text,
  })) as SegmentView[];
}

// The contract's arithmetic (logic/src/lens.rs), for the answer key's overall.
const div = (sum: number, n: number) => Math.floor((sum + Math.floor(n / 2)) / n);
function overall(c: Call, brief: Brief) {
  const knowledge = c.key.answers.length ? div(c.key.answers.reduce((s, a) => s + a.score, 0), c.key.answers.length) : null;
  let sum = 0;
  let w = 0;
  for (const x of c.key.criteria) {
    const weight = Math.max(1, brief.criteria.find((b) => b.name === x.name)?.weight ?? 1);
    sum += x.score * weight;
    w += weight;
  }
  const criteria = w ? div(sum, w) : null;
  const parts = ([[c.key.attitude, 25], [knowledge, 35], [criteria, 40]] as const).filter(([s]) => s != null);
  const weights = parts.reduce((n, [, x]) => n + x, 0);
  return { knowledge, overall: div(parts.reduce((n, [s, x]) => n + (s ?? 0) * x, 0), weights) };
}

it("there are scenarios", () => {
  expect(scenarios.length).toBeGreaterThan(0);
});

describe.each(scenarios)("%s", (_file, sc) => {
  it("has a brief the page accepts", () => {
    expect(briefReady(sc.brief)).toBe(true);
    expect(sc.brief.role.length).toBeLessThanOrEqual(BRIEF_LIMITS.role);
    expect(sc.brief.questions.length).toBeLessThanOrEqual(BRIEF_LIMITS.questions);
    expect(sc.brief.criteria.length).toBeLessThanOrEqual(BRIEF_LIMITS.criteria);
  });

  it.each(sc.calls.map((c) => [c.id, c] as const))("call %s: questions found, lines fit", (_id, c) => {
    const segs = segments(c);
    const candidate = labelOf(c);
    expect(pairQuestions(segs, candidate).length).toBeGreaterThanOrEqual(3);
    expect(fitLensLines(segs, (k) => k).length).toBeGreaterThan(0);
  });

  it("talk stats alone put a weak call below a strong one", () => {
    const att = (c: Call) => attitudeOf(attitudeSignals(segments(c), labelOf(c), null)).score;
    const strong = sc.calls.filter((c) => c.tier === "strong").map(att);
    const weak = sc.calls.filter((c) => c.tier === "weak").map(att);
    // A scenario whose weak call is weak in content only (fluent, long answers) opts out.
    if (!strong.length || !weak.length || sc.expect.talkStatsSeparate === false) return;
    expect(Math.min(...strong)).toBeGreaterThan(Math.max(...weak));
  });

  it("the answer key ranks the calls as expected", () => {
    const reviews = sc.calls.map((c) => ({
      meetingId: c.id,
      name: c.candidate,
      attitude: { score: c.key.attitude, note: "" },
      ...overall(c, sc.brief),
    }));
    const order = rankReviews(reviews).map((r) => r.meetingId);
    expect(order).toEqual(sc.expect.order);
    expect(order[0]).toBe(sc.expect.best);
  });
});
