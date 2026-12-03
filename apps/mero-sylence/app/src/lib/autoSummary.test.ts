import { describe, expect, it } from "vitest";
import { shouldAutoSummarize } from "./autoSummary";

const base = { live: false, summary: "", canEdit: true, lines: 12, complete: true, engine: "nearai" as const, busy: false, tried: false };

describe("writing a summary without being asked", () => {
  it("does for an ended call with no summary, NEAR AI chosen", () => {
    expect(shouldAutoSummarize(base)).toBe(true);
  });

  it("doesn't when anything says not to", () => {
    expect(shouldAutoSummarize({ ...base, live: true })).toBe(false);
    expect(shouldAutoSummarize({ ...base, summary: "Agreed the launch date." })).toBe(false);
    expect(shouldAutoSummarize({ ...base, canEdit: false })).toBe(false);
    expect(shouldAutoSummarize({ ...base, lines: 2 })).toBe(false);
    expect(shouldAutoSummarize({ ...base, complete: false })).toBe(false);
    // A local model needs the person's yes to download.
    expect(shouldAutoSummarize({ ...base, engine: "local" })).toBe(false);
    expect(shouldAutoSummarize({ ...base, busy: true })).toBe(false);
    expect(shouldAutoSummarize({ ...base, tried: true })).toBe(false);
  });
});
