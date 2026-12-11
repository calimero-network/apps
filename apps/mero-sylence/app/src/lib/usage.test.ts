import { describe, expect, it } from "vitest";
import { USAGE_KEY, activityOf, bytesOf, countLocalRun, hoursOf, readLocalRuns } from "./usage";

/** A Storage holding only what the counter writes. */
function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

describe("local run counter", () => {
  it("starts at zero and counts each kind on its own", () => {
    const store = memory();
    expect(readLocalRuns(store)).toEqual({ transcription: 0, summary: 0, actions: 0, analyze: 0 });
    countLocalRun("summary", store);
    countLocalRun("summary", store);
    countLocalRun("transcription", store);
    expect(readLocalRuns(store)).toEqual({ transcription: 1, summary: 2, actions: 0, analyze: 0 });
    expect(JSON.parse(store.data.get(USAGE_KEY)!)).toEqual({ runs: { transcription: 1, summary: 2, actions: 0, analyze: 0 } });
  });

  it("reads a damaged or foreign entry as nothing", () => {
    expect(readLocalRuns(memory({ [USAGE_KEY]: "{not json" }))).toEqual({ transcription: 0, summary: 0, actions: 0, analyze: 0 });
    expect(readLocalRuns(memory({ [USAGE_KEY]: JSON.stringify({ runs: { summary: -3, actions: "7", analyze: 2.9, other: 5 } }) }))).toEqual({
      transcription: 0,
      summary: 0,
      actions: 7,
      analyze: 2,
    });
  });

  it("keeps working when the store refuses writes or is missing", () => {
    const store = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(() => countLocalRun("analyze", store)).not.toThrow();
    expect(() => countLocalRun("analyze", null)).not.toThrow();
    expect(readLocalRuns(null).analyze).toBe(0);
  });

  it("uses this browser's localStorage by default", () => {
    localStorage.removeItem(USAGE_KEY);
    countLocalRun("actions");
    expect(readLocalRuns().actions).toBe(1);
    localStorage.removeItem(USAGE_KEY);
  });
});

describe("usage figures", () => {
  it("adds up the meetings", () => {
    expect(
      activityOf([
        { durationMs: 1_800_000, words: 4_000, openActions: 2 },
        { durationMs: 5_400_000, words: 12_500, openActions: 0 },
      ]),
    ).toEqual({ meetings: 2, durationMs: 7_200_000, words: 16_500, openActions: 2 });
    expect(activityOf([])).toEqual({ meetings: 0, durationMs: 0, words: 0, openActions: 0 });
  });

  it("writes hours and bytes plainly", () => {
    expect(hoursOf(0)).toBe("0 h");
    expect(hoursOf(1_800_000)).toBe("0.5 h");
    expect(hoursOf(36_000_000)).toBe("10 h");
    expect(bytesOf(0)).toBe("0 B");
    expect(bytesOf(820)).toBe("820 B");
    expect(bytesOf(12_400_000)).toBe("12.4 MB");
    expect(bytesOf(1_600_000_000)).toBe("1.6 GB");
    expect(bytesOf(250_000_000)).toBe("250 MB");
  });
});
