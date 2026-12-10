import { CalimeroError, NotFound, SealedTransportError, UnavailableError } from "@calimero-network/mero-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { backoffMs, isTransient, withRetry } from "./retry";

afterEach(() => {
  vi.useRealTimers();
});

describe("isTransient", () => {
  it("is a 503 or a node out of reach, and a gateway's 502 or 504", () => {
    expect(isTransient(new UnavailableError("UNAVAILABLE", "503 UNAVAILABLE: busy"))).toBe(true);
    expect(isTransient(new UnavailableError("NETWORK", "the node could not be reached"))).toBe(true);
    expect(isTransient(new CalimeroError(502, "BAD_GATEWAY", "bad gateway"))).toBe(true);
    expect(isTransient(new CalimeroError(504, "GATEWAY_TIMEOUT", "timeout"))).toBe(true);
  });

  it("is the same statuses refusing the sealed envelope, as a proxy in front of the node does", () => {
    for (const status of [502, 503, 504]) {
      expect(isTransient(new SealedTransportError(status, undefined, `Sealed request refused: HTTP ${status}`))).toBe(true);
    }
    expect(isTransient(new SealedTransportError(400, "bad_envelope", "Sealed request refused: bad envelope"))).toBe(false);
    expect(isTransient(new SealedTransportError(409, "unknown_session", "Sealed request refused: unknown session"))).toBe(false);
  });

  it("is never a refusal", () => {
    expect(isTransient(new NotFound("not found"))).toBe(false);
    expect(isTransient(new CalimeroError(400, "BAD_REQUEST", "no"))).toBe(false);
    expect(isTransient(new CalimeroError(409, "CONFLICT", "no"))).toBe(false);
    expect(isTransient(new Error("boom"))).toBe(false);
  });
});

describe("backoffMs", () => {
  it("doubles up to the cap, with up to half of it random", () => {
    expect(backoffMs(0, () => 0)).toBe(500);
    expect(backoffMs(0, () => 1)).toBe(1_000);
    expect(backoffMs(2, () => 0)).toBe(2_000);
    expect(backoffMs(10, () => 1)).toBe(8_000);
    expect(backoffMs(10, () => 1, 30_000)).toBe(30_000);
  });
});

describe("withRetry", () => {
  it("sends again after a transient failure and answers the success", async () => {
    vi.useFakeTimers();
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new UnavailableError("UNAVAILABLE", "503 UNAVAILABLE: busy"))
      .mockRejectedValueOnce(new CalimeroError(502, "BAD_GATEWAY", "bad gateway"))
      .mockResolvedValue("ok");
    const out = withRetry(fn);
    await vi.runAllTimersAsync();
    await expect(out).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("never sends again what mero-js could not get to any node", async () => {
    const down = new UnavailableError("NETWORK", "the node could not be reached");
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(down);
    await expect(withRetry(fn)).rejects.toBe(down);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("never sends a refusal again", async () => {
    const refused = new CalimeroError(403, "FORBIDDEN", "no");
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(refused);
    await expect(withRetry(fn)).rejects.toBe(refused);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("gives up after its retries with the last failure", async () => {
    vi.useFakeTimers();
    const down = new UnavailableError("UNAVAILABLE", "503 UNAVAILABLE: busy");
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(down);
    const out = withRetry(fn);
    const settled = out.catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await settled).toBe(down);
    expect(fn).toHaveBeenCalledTimes(4);
  });
});
