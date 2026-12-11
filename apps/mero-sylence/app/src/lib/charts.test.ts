import { describe, expect, it } from "vitest";
import {
  bucketSize,
  chartSpan,
  niceScale,
  paceBuckets,
  paceSummary,
  shareSegments,
  speakerAt,
  tickLabel,
  timeTicks,
  toneMix,
} from "./charts";
import { talkStats } from "./stats";

const MIN = 60_000;

describe("time axis", () => {
  it("spans the recording, or the last line if it runs later", () => {
    expect(chartSpan([{ startMs: 0, endMs: 5_000 }], 10_000)).toBe(10_000);
    expect(chartSpan([{ startMs: 0, endMs: 12_000 }], 10_000)).toBe(12_000);
    expect(chartSpan([], 0)).toBe(1);
  });

  it("picks clean ticks, at most six", () => {
    expect(timeTicks(45 * MIN)).toEqual([0, 10, 20, 30, 40].map((m) => m * MIN));
    expect(timeTicks(4 * MIN)).toEqual([0, 1, 2, 3, 4].map((m) => m * MIN));
    expect(timeTicks(50_000)).toEqual([0, 15_000, 30_000, 45_000]);
    for (const span of [MIN, 7 * MIN, 95 * MIN, 300 * MIN]) expect(timeTicks(span).length).toBeLessThanOrEqual(6);
  });

  it("labels ticks short", () => {
    expect(tickLabel(0)).toBe("0");
    expect(tickLabel(45_000)).toBe("45s");
    expect(tickLabel(12 * MIN)).toBe("12m");
    expect(tickLabel(60 * MIN)).toBe("1h");
    expect(tickLabel(90 * MIN)).toBe("1h 30m");
  });
});

describe("pace buckets", () => {
  it("sizes buckets to keep at most thirty", () => {
    expect(bucketSize(10 * MIN)).toBe(30_000);
    expect(bucketSize(25 * MIN)).toBe(MIN);
    expect(bucketSize(55 * MIN)).toBe(2 * MIN);
    expect(bucketSize(140 * MIN)).toBe(5 * MIN);
  });

  it("spreads a line's words over the buckets it covers, and leaves silences at zero", () => {
    const buckets = paceBuckets(
      [
        { startMs: 30_000, endMs: 90_000, text: "one two three four" },
        { startMs: 200_000, endMs: 210_000, text: "five six" },
      ],
      4 * MIN,
      MIN,
    );
    expect(buckets.map((b) => b.words)).toEqual([2, 2, 0, 2]);
    expect(buckets.map((b) => b.wpm)).toEqual([2, 2, 0, 2]);
    expect(buckets[3]).toMatchObject({ startMs: 3 * MIN, endMs: 4 * MIN });
  });

  it("counts a zero-length line in the bucket it starts in, and clips the last bucket to the span", () => {
    const buckets = paceBuckets([{ startMs: 70_000, endMs: 70_000, text: "hi there" }], 90_000, MIN);
    expect(buckets.map((b) => b.words)).toEqual([0, 2]);
    expect(buckets[1]!.endMs).toBe(90_000);
    expect(buckets[1]!.wpm).toBe(4);
  });

  it("summarises the peak, the quiet buckets and the average", () => {
    const s = paceSummary([
      { startMs: 0, endMs: MIN, words: 100, wpm: 100 },
      { startMs: MIN, endMs: 2 * MIN, words: 0, wpm: 0 },
      { startMs: 2 * MIN, endMs: 3 * MIN, words: 140, wpm: 140 },
    ]);
    expect(s.peak?.startMs).toBe(2 * MIN);
    expect(s.quiet).toBe(1);
    expect(s.averageWpm).toBe(80);
    expect(paceSummary([]).peak).toBeNull();
  });
});

describe("niceScale", () => {
  it("rounds the top up to a clean step", () => {
    expect(niceScale(47)).toEqual({ max: 60, ticks: [0, 20, 40, 60] });
    expect(niceScale(160)).toEqual({ max: 200, ticks: [0, 50, 100, 150, 200] });
    expect(niceScale(0)).toEqual({ max: 1, ticks: [0, 1] });
  });
});

describe("shareSegments", () => {
  it("lays speakers end to end, biggest first, skipping the silent", () => {
    const stats = talkStats(
      [
        { startMs: 0, endMs: 3_000, text: "a", label: "A" },
        { startMs: 3_000, endMs: 4_000, text: "b", label: "B" },
        { startMs: 4_000, endMs: 4_000, text: "c", label: "C" },
      ],
      (s) => s.label,
    );
    const segs = shareSegments(stats.speakers);
    expect(segs.map((s) => [s.label, s.from, s.share])).toEqual([
      ["A", 0, 0.75],
      ["B", 0.75, 0.25],
    ]);
  });
});

describe("toneMix", () => {
  it("collapses emotions into positive, curious and concerned shares besides neutral, in speaker order", () => {
    const mix = toneMix(
      [
        {
          label: "B",
          tone: "concerned",
          profile: "",
          keyPoints: [],
          emotions: [
            { label: "disappointment", share: 300 },
            { label: "neutral", share: 100 },
          ],
        },
        {
          label: "A",
          tone: "positive",
          profile: "",
          keyPoints: [],
          emotions: [
            { label: "joy", share: 250 },
            { label: "approval", share: 250 },
            { label: "curiosity", share: 250 },
            { label: "annoyance", share: 250 },
          ],
        },
        { label: "C", tone: "neutral", profile: "", keyPoints: [], emotions: [] },
      ],
      ["A", "B"],
    );
    expect(mix).toEqual([
      { label: "A", positive: 0.5, curious: 0.25, concerned: 0.25, neutral: 0 },
      { label: "B", positive: 0, curious: 0, concerned: 1, neutral: 0.25 },
    ]);
  });

  it("reads Cloud AI tone labels", () => {
    const mix = toneMix([
      {
        label: "John",
        tone: "concerned",
        profile: "",
        keyPoints: [],
        emotions: [
          { label: "neutral", share: 500 },
          { label: "concerned", share: 300 },
          { label: "curious", share: 100 },
          { label: "enthusiastic", share: 100 },
        ],
      },
      { label: "Eve", tone: "neutral", profile: "", keyPoints: [], emotions: [{ label: "neutral", share: 1000 }] },
    ]);
    expect(mix).toEqual([
      { label: "John", positive: 0.2, curious: 0.2, concerned: 0.6, neutral: 0.5 },
      { label: "Eve", positive: 0, curious: 0, concerned: 0, neutral: 1 },
    ]);
  });
});

describe("speakerAt", () => {
  it("finds who was speaking at a time", () => {
    const lines = [
      { startMs: 0, endMs: 1_000, who: "A" },
      { startMs: 2_000, endMs: 3_000, who: "B" },
    ];
    expect(speakerAt(lines, (l) => l.who, 500)).toBe("A");
    expect(speakerAt(lines, (l) => l.who, 2_500)).toBe("B");
    expect(speakerAt(lines, (l) => l.who, 1_500)).toBeNull();
  });
});
