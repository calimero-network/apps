import { describe, expect, it } from "vitest";
import { canTellVoices, inRuns, unnamedLines, voiceNames, worthTellingVoices } from "./voices";

const line = (seq: number, startMs: number, endMs: number, name = "", speaker = "others") => ({ seq, speaker, name, startMs, endMs });

describe("telling voices apart", () => {
  it("names each unnamed line after the voice overlapping it most, numbered by who spoke first", () => {
    const lines = [line(0, 0, 2_000), line(1, 2_100, 4_000), line(2, 4_100, 6_000), line(3, 6_100, 7_000, "Eve"), line(4, 7_100, 8_000, "", "you")];
    const turns = [
      { start: 0, end: 2.05, id: 7 },
      { start: 2.05, end: 4.05, id: 3 },
      { start: 4.05, end: 6.2, id: 7 },
    ];
    expect(voiceNames(lines, turns)).toEqual([
      { seq: 0, name: "Voice 1" },
      { seq: 1, name: "Voice 2" },
      { seq: 2, name: "Voice 1" },
    ]);
  });

  it("leaves lines alone when there are no voices", () => {
    expect(voiceNames([line(0, 0, 1_000)], [])).toEqual([]);
  });

  it("offers itself only for a meeting with its recording and unnamed lines", () => {
    const three = [line(0, 0, 1), line(1, 1, 2), line(2, 2, 3)];
    expect(canTellVoices({ audio: { blob: "b" } }, three)).toBe(true);
    expect(canTellVoices({ audio: null }, three)).toBe(false);
    expect(canTellVoices({ audio: { blob: "b" } }, [line(0, 0, 1, "Eve"), line(1, 0, 1, "", "you")])).toBe(false);
    expect(unnamedLines([line(0, 0, 1, "  ")])).toHaveLength(1);
  });

  it("is worth it only when a real share of lines is unnamed", () => {
    const named = (n: number) => Array.from({ length: n }, (_, i) => line(100 + i, 0, 1, "Eve"));
    const unnamed = (n: number) => Array.from({ length: n }, (_, i) => line(i, 0, 1));
    expect(worthTellingVoices([])).toBe(false);
    // one stray unnamed line in a named call
    expect(worthTellingVoices([...unnamed(1), ...named(40)])).toBe(false);
    // two lines are too few, even when they are all there is
    expect(worthTellingVoices(unnamed(2))).toBe(false);
    // three unnamed lines, but under 15% of the call
    expect(worthTellingVoices([...unnamed(3), ...named(30)])).toBe(false);
    // three unnamed lines at exactly 15%
    expect(worthTellingVoices([...unnamed(3), ...named(17)])).toBe(true);
    // an upload: every line unnamed
    expect(worthTellingVoices(unnamed(120))).toBe(true);
    // your own lines count toward the total but are never unnamed
    expect(worthTellingVoices([...unnamed(3), ...Array.from({ length: 30 }, (_, i) => line(200 + i, 0, 1, "", "you"))])).toBe(false);
  });

  it("names at most 500 lines a call", () => {
    expect(inRuns(Array.from({ length: 1_201 }, (_, i) => i)).map((r) => r.length)).toEqual([500, 500, 201]);
  });
});
