import { AppError, ArgsTooLarge, CalimeroError, LoginRequired, NotFound, UnavailableError } from "@calimero-network/mero-js";
import { describe, expect, it } from "vitest";
import { backoff, isPermanent, isTransient, mayBeGone, withKeyedTries, withTries } from "./retry";

const refused = (code: string) => new AppError("refused", { code, fields: { message: "a meeting keeps at most 10000 segments" } });

describe("retrying a call to the node", () => {
  it("knows a refusal no retry fixes by its type", () => {
    expect(isPermanent(refused("Refused"))).toBe(true);
    expect(isPermanent(refused("NotFound"))).toBe(true);
    // The node's 404 is not a refusal: the caller checks the workspace list first.
    expect(isPermanent(new NotFound("no such app"))).toBe(false);
    expect(mayBeGone(new NotFound("no such app"))).toBe(true);
    expect(mayBeGone(refused("NotFound"))).toBe(false);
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

describe("retrying a call that is not safe to repeat", () => {
  it("knows a failure of the way to the node", () => {
    expect(isTransient(new UnavailableError("UNAVAILABLE", "rolling out"))).toBe(true);
    expect(isTransient(new CalimeroError(502, "BAD_GATEWAY", "bad gateway"))).toBe(true);
    expect(isTransient(new CalimeroError(504, "GATEWAY_TIMEOUT", "gateway timeout"))).toBe(true);
    expect(isTransient(new NotFound("no such app"))).toBe(false);
    expect(isTransient(refused("CloudAi"))).toBe(false);
    expect(isTransient(new Error("offline"))).toBe(false);
  });

  it("sends the same idempotency key on every try", async () => {
    const keys: string[] = [];
    const r = await withKeyedTries(
      async (key) => {
        keys.push(key);
        if (keys.length < 3) throw new UnavailableError("TIMEOUT", "the answer was lost");
        return "attached";
      },
      3,
      async () => undefined,
    );
    expect(r).toBe("attached");
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBeTruthy();
  });

  it("with only transient failures retried: once more on a 503 with the same key, never after a refusal", async () => {
    const keys: string[] = [];
    const queued = await withKeyedTries(
      async (key) => {
        keys.push(key);
        if (keys.length === 1) throw new UnavailableError("UNAVAILABLE", "503");
        return 3;
      },
      3,
      async () => undefined,
      isTransient,
    );
    expect(queued).toBe(3);
    expect(keys).toEqual([keys[0], keys[0]]);

    let calls = 0;
    const e = refused("CloudAi");
    await expect(
      withKeyedTries(
        async () => {
          calls++;
          throw e;
        },
        3,
        async () => undefined,
        isTransient,
      ),
    ).rejects.toBe(e);
    expect(calls).toBe(1);
  });

  it("hands a 404 back at once, for the caller to check the workspace list", async () => {
    let calls = 0;
    const e = new NotFound("no such app");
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
