import { CalimeroError, NotFound, UnavailableError } from "@calimero-network/mero-js";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MeroSylenceClient } from "./sylenceApi";
import { admitted, useRead, useWorkspace, workspaceBlobs } from "./useWorkspace";

/** What the node's workspace list answers (`listWorkspaces`); a throw is a list that could not be read. */
const listed = vi.fn<() => Promise<{ appId: string }[]>>();
vi.mock("./lib/orgs", () => ({ listWorkspaces: () => listed() }));

/** The signed-in client's views: `myAccount` for the stream's head, anything else as the test says. */
const answerView = vi.fn<(method: string) => Promise<unknown>>();
/** Each stream the hook opens; `end` closes it as a restarting node would. */
const streams: { end: () => void }[] = [];
const CALIMERO = {
  apps: {
    call: vi.fn(),
    view: vi.fn(async (args: { method: string }) =>
      args.method === "myAccount" ? { result: "acc", index: 4 } : { result: await answerView(args.method), index: 4 },
    ),
  },
  events: (_app: string, _from: number, signal?: AbortSignal): AsyncIterable<never> => ({
    [Symbol.asyncIterator]: () => ({
      next: () =>
        new Promise<IteratorResult<never>>((resolve) => {
          const end = () => resolve({ done: true, value: undefined });
          streams.push({ end });
          signal?.addEventListener("abort", end);
        }),
    }),
  }),
};
vi.mock("./sessionContext", () => ({
  useSignedIn: () => ({ client: CALIMERO, source: SOURCE, after: AFTER }),
}));
const AFTER = () => undefined;
const SOURCE = { package: "com.calimero.sylence" };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  listed.mockReset();
  answerView.mockReset();
  streams.length = 0;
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

describe("useWorkspace, when the node answers 404", () => {
  async function notFoundOnce(list: () => Promise<{ appId: string }[]>) {
    vi.useFakeTimers();
    listed.mockImplementation(list);
    answerView.mockRejectedValue(new NotFound("404 NOT_FOUND: no such app"));
    const onLost = vi.fn();
    const { result } = renderHook(() => useWorkspace("a1", onLost));
    await act(async () => {
      await expect(result.current.client!.listMeetings()).rejects.toBeInstanceOf(NotFound);
      await expect(result.current.client!.openActions()).rejects.toBeInstanceOf(NotFound);
      await vi.advanceTimersByTimeAsync(5_000);
    });
    return onLost;
  }

  it("keeps the workspace while the workspace list still has it", async () => {
    const onLost = await notFoundOnce(async () => [{ appId: "a1" }]);
    expect(listed).toHaveBeenCalledTimes(1);
    expect(onLost).not.toHaveBeenCalled();
  });

  it("keeps the workspace when the list cannot be read either", async () => {
    const onLost = await notFoundOnce(async () => {
      throw new UnavailableError("NETWORK", "down");
    });
    expect(onLost).not.toHaveBeenCalled();
  });

  it("loses the workspace once the list, read again a moment later, no longer has it", async () => {
    const onLost = await notFoundOnce(async () => [{ appId: "a2" }]);
    expect(onLost).toHaveBeenCalledTimes(1);
  });
});

describe("useWorkspace's event stream", () => {
  it("opens again, after a pause, when the node closes it, and re-reads what it missed", async () => {
    vi.useFakeTimers();
    listed.mockResolvedValue([{ appId: "a1" }]);
    const { result } = renderHook(() => useWorkspace("a1"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(streams).toHaveLength(1);
    const before = result.current.version;
    await act(async () => {
      streams[0]!.end();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.version).toBeGreaterThan(before);
    expect(streams).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(streams).toHaveLength(2);
    // And again after a second drop, with a longer pause.
    await act(async () => {
      streams[1]!.end();
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(streams).toHaveLength(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_300);
    });
    expect(streams).toHaveLength(3);
  });

  it("stops for good once the workspace is closed", async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useWorkspace("a1"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(streams).toHaveLength(1);
  });
});

describe("useRead", () => {
  it("keeps the error itself, and reads again on retry", async () => {
    const down = new UnavailableError("NETWORK", "down");
    const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(down).mockResolvedValue("fresh");
    const client = {} as MeroSylenceClient;
    const { result } = renderHook(() => useRead(client, 0, load, []));
    await act(async () => {});
    expect(result.current.error).toBe(down);
    await act(async () => {
      result.current.retry();
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe("fresh");
    expect(result.current.error).toBeNull();
  });
});
