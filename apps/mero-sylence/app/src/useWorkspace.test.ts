import { CalimeroError, UnavailableError } from "@calimero-network/mero-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { admitted, workspaceBlobs } from "./useWorkspace";

afterEach(() => {
  vi.useRealTimers();
});

const down = () => new UnavailableError("NETWORK", "the node could not be reached");

function transport(call: (args: Record<string, unknown>) => Promise<unknown>, view = call) {
  return {
    apps: {
      call: vi.fn((args: Record<string, unknown>) => call(args)),
      view: vi.fn((args: Record<string, unknown>) => view(args)),
    },
  } as unknown as Parameters<typeof admitted>[0] & {
    apps: { call: ReturnType<typeof vi.fn>; view: ReturnType<typeof vi.fn> };
  };
}

describe("admitted", () => {
  it("sends a call again after a transient failure, with the same idempotency key", async () => {
    vi.useFakeTimers();
    let tries = 0;
    const t = transport(async () => {
      if (++tries === 1) throw down();
      return { result: "m1" };
    });
    const out = admitted(t, () => {}).apps.call({ app: "a", method: "startMeeting", args: {} });
    await vi.runAllTimersAsync();
    await expect(out).resolves.toEqual({ result: "m1" });
    const keys = t.apps.call.mock.calls.map(([args]) => (args as { idempotencyKey?: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("reads a view again after a gateway timeout", async () => {
    vi.useFakeTimers();
    let tries = 0;
    const t = transport(async () => {
      if (++tries === 1) throw new CalimeroError(504, "GATEWAY_TIMEOUT", "timeout");
      return { result: [] };
    });
    const out = admitted(t, () => {}).apps.view({ app: "a", method: "listMeetings" });
    await vi.runAllTimersAsync();
    await expect(out).resolves.toEqual({ result: [] });
    expect(t.apps.view).toHaveBeenCalledTimes(2);
  });

  it("never sends a refused call again", async () => {
    const refused = new CalimeroError(403, "FORBIDDEN", "no");
    const t = transport(async () => {
      throw refused;
    });
    await expect(admitted(t, () => {}).apps.call({ app: "a", method: "addAction", args: {} })).rejects.toBe(refused);
    expect(t.apps.call).toHaveBeenCalledTimes(1);
  });
});

describe("workspaceBlobs", () => {
  it("sends a recording's part again after a transient failure, with the same key", async () => {
    vi.useFakeTimers();
    let tries = 0;
    const callWithBody = vi.fn(async () => {
      if (++tries === 1) throw down();
      return {};
    });
    const blobs = workspaceBlobs({ callWithBody }, "a", () => {}, async () => ({
      audio: { blob: "b", mime: "audio/webm", size: 3, durationMs: 1_000 },
    }));
    const out = blobs.upload("m1", new Uint8Array([1, 2, 3]), "audio/webm", 1_000);
    await vi.runAllTimersAsync();
    await expect(out).resolves.toMatchObject({ blob: "b" });
    const keys = callWithBody.mock.calls.map((c) => (c as unknown[])[4] as { idempotencyKey?: string } | undefined);
    expect(keys).toHaveLength(2);
    expect(keys[0]?.idempotencyKey).toEqual(expect.any(String));
    expect(keys[1]?.idempotencyKey).toBe(keys[0]?.idempotencyKey);
  });
});
