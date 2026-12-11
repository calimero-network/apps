import { AppError, ArgsTooLarge, LoginRequired, NotFound, UnavailableError } from "@calimero-network/mero-js";
import { describe, expect, it } from "vitest";
import { backoff, isPermanent, withTries } from "./retry";

const refused = (code: string) => new AppError("refused", { code, fields: { message: "a meeting keeps at most 10000 segments" } });

describe("retrying a call to the node", () => {
  it("knows a refusal no retry fixes by its type", () => {
    expect(isPermanent(refused("Refused"))).toBe(true);
    expect(isPermanent(refused("NotFound"))).toBe(true);
    expect(isPermanent(new NotFound("no such app"))).toBe(true);
    expect(isPermanent(new ArgsTooLarge("too large"))).toBe(true);
    expect(isPermanent(new UnavailableError("UNAVAILABLE", "rolling out"))).toBe(false);
    expect(isPermanent(new LoginRequired("sign in"))).toBe(false);
    expect(isPermanent(new Error("Failed to fetch"))).toBe(false);
  });

  it("backs off with jitter, doubling up to its cap", () => {
    expect(backoff(0)).toBe(0);
    expect(backoff(1, 60_000, () => 1)).toBe(1_000);
    expect(backoff(1, 60_000, () => 0)).toBe(500);
    expect(backoff(4, 60_000, () => 1)).toBe(8_000);
    expect(backoff(30, 60_000, () => 1)).toBe(60_000);
    expect(backoff(30, 900_000, () => 1)).toBe(900_000);
    for (let i = 0; i < 50; i++) {
      const ms = backoff(3);
      expect(ms).toBeGreaterThanOrEqual(2_000);
      expect(ms).toBeLessThanOrEqual(4_000);
    }
  });

  it("tries a transient failure again after a wait", async () => {
    const waits: number[] = [];
    let calls = 0;
    const r = await withTries(
      async () => {
        if (++calls < 3) throw new UnavailableError("UNAVAILABLE", "503");
        return "ok";
      },
      3,
      async (ms) => void waits.push(ms),
    );
    expect(r).toBe("ok");
    expect(waits).toHaveLength(2);
    expect(waits[1]!).toBeGreaterThanOrEqual(1_000);
  });

  it("gives up at once on a permanent refusal", async () => {
    let calls = 0;
    const e = refused("Forbidden");
    await expect(
      withTries(
        async () => {
          calls++;
          throw e;
        },
        3,
        async () => undefined,
      ),
    ).rejects.toBe(e);
    expect(calls).toBe(1);
  });
});
