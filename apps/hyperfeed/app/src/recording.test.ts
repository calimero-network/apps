import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordSurely, RETRY_MS } from "./recording";

const failing = (error: unknown, times: number) => {
  const record = vi.fn(async () => undefined);
  for (let i = 0; i < times; i++) record.mockRejectedValueOnce(error);
  return record;
};

describe("recordSurely", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("records one that did not get through the first time", async () => {
    const record = failing(new TypeError("Failed to fetch"), 2);
    const done = recordSurely(record, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(3_000);
    await done;
    expect(record).toHaveBeenCalledTimes(3);
  });

  it("does not ask again for what the feed refused", async () => {
    const refused = Object.assign(new Error("title is too long"), { status: 422 });
    const record = failing(refused, 9);
    await expect(recordSurely(record, new AbortController().signal)).rejects.toBe(refused);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("gives up within the 10 seconds in which a repeat is the same row", async () => {
    expect(RETRY_MS.reduce((a, b) => a + b)).toBeLessThan(10_000);
    const record = failing(new Error("offline"), 9);
    const done = expect(recordSurely(record, new AbortController().signal)).rejects.toThrow("offline");
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(record).toHaveBeenCalledTimes(RETRY_MS.length + 1);
  });
});
