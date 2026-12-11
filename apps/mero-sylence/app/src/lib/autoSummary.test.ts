import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldAutoSummarize, useAutoSummary } from "./autoSummary";
import { CLOUD_AI_READY, setAnalyzeWith } from "./analyzeWith";

afterEach(() => localStorage.clear());

const base = { live: false, summary: "", canEdit: true, lines: 12, complete: true, engine: "cloud" as const, busy: false, tried: false };

describe("writing a summary without being asked", () => {
  it("does for an ended call with no summary, Cloud AI chosen", () => {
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

describe("the automatic summary follows the summary's own choice", () => {
  const opts = (run: (o: { engine: string }) => Promise<void>, canAfford?: () => Promise<boolean>) => ({
    meetingId: "m1",
    live: false,
    summary: "",
    canEdit: true,
    lines: 12,
    complete: true,
    busy: false,
    run,
    canAfford,
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("never asks Cloud AI with the summary on this laptop, whatever Analyze or the shared choice keep", async () => {
    setAnalyzeWith("cloud");
    setAnalyzeWith("cloud", "analyze");
    setAnalyzeWith("local", "summary");
    const run = vi.fn(async () => undefined);
    renderHook(() => useAutoSummary(opts(run)));
    await settle();
    expect(run).not.toHaveBeenCalled();
  });

  it.skipIf(CLOUD_AI_READY)("stays on this laptop while Cloud AI can't be picked, even with Cloud AI kept for the summary", async () => {
    setAnalyzeWith("cloud", "summary");
    const run = vi.fn(async () => undefined);
    renderHook(() => useAutoSummary(opts(run)));
    await settle();
    expect(run).not.toHaveBeenCalled();
  });

  it.skipIf(!CLOUD_AI_READY)("writes it with Cloud AI when that is the summary's choice, even with Analyze on this laptop", async () => {
    setAnalyzeWith("local", "analyze");
    setAnalyzeWith("cloud", "summary");
    const run = vi.fn(async () => undefined);
    renderHook(() => useAutoSummary(opts(run)));
    await waitFor(() => expect(run).toHaveBeenCalledWith({ engine: "cloud" }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.skipIf(!CLOUD_AI_READY)("runs nothing when the summary's choice turns to this laptop while the balance is checked", async () => {
    setAnalyzeWith("cloud", "summary");
    const run = vi.fn(async () => undefined);
    let afford: (ok: boolean) => void = () => undefined;
    const canAfford = vi.fn(() => new Promise<boolean>((r) => (afford = r)));
    renderHook(() => useAutoSummary(opts(run, canAfford)));
    await waitFor(() => expect(canAfford).toHaveBeenCalled());
    setAnalyzeWith("local", "summary");
    afford(true);
    await settle();
    expect(run).not.toHaveBeenCalled();
  });
});
