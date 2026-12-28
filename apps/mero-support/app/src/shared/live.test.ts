// The widget's fallbacks (live.ts): what it does where a node refuses a visitor the event
// stream, presence or a byte body, as every cluster before cluster version 1.0.3 does.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  VISITOR_BODY_BYTES,
  agentsTyping,
  canAllowUploads,
  follow,
  linkBodiesRefused,
  linkTakesUploads,
  linkUploadsUnsupported,
  sizeLabel,
  sendInPiecesInstead,
  unsupported,
  uploadAll,
  visitorPresence,
  type StreamMode,
} from "./live";

const refused = (status: number, code: string) => Object.assign(new Error(code), { status, code });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("unsupported", () => {
  it("is a node, release or link that does not offer the feature to a visitor", () => {
    for (const e of [
      refused(409, "FEATURE_NOT_ACTIVE"),
      refused(403, "VISITOR_ONLY"),
      refused(403, "FORBIDDEN"),
      refused(404, "NOT_FOUND"),
      refused(400, "NO_BODY_EXPECTED"),
      { code: "UnknownMethod" },
    ]) {
      expect(unsupported(e)).toBe(true);
    }
  });
  it("is not one request that failed: the widget tries again", () => {
    for (const e of [refused(429, "TOO_MANY_VISITS"), refused(401, "UNAUTHENTICATED"), refused(503, "UNAVAILABLE"), new Error("network"), null]) {
      expect(unsupported(e)).toBe(false);
    }
  });
  it("sends a file in pieces after any of those, or when it is over the link's own limit", () => {
    expect(sendInPiecesInstead(refused(413, "TOO_LARGE"))).toBe(true);
    expect(sendInPiecesInstead(refused(409, "FEATURE_NOT_ACTIVE"))).toBe(true);
    expect(sendInPiecesInstead({ code: "TooLarge" })).toBe(false);
  });
  it("makes the link again without bodies when only they were refused", () => {
    expect(linkBodiesRefused(refused(409, "FEATURE_NOT_ACTIVE"))).toBe(true);
    expect(linkBodiesRefused(refused(400, "BAD_REQUEST"))).toBe(true); // rc.47: an unknown field
    expect(linkBodiesRefused(refused(403, "FORBIDDEN"))).toBe(false);
    expect(linkBodiesRefused(new Error("NotAllowedError: the passkey prompt was dismissed"))).toBe(false);
  });
});

/** An async iterable whose frames the test pushes, and ends or breaks. */
function frames<T>() {
  const queue: T[] = [];
  let wake: (() => void) | null = null;
  let end: "open" | "done" | Error = "open";
  const iterable: AsyncIterable<T> = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (queue.length) yield queue.shift() as T;
        if (end instanceof Error) throw end;
        if (end === "done") return;
        await new Promise<void>((r) => (wake = r));
      }
    },
  };
  const poke = () => { const w = wake; wake = null; w?.(); };
  return {
    iterable,
    push: (f: T) => { queue.push(f); poke(); },
    drop: (e?: Error) => { end = e ?? "done"; poke(); },
  };
}

describe("an existing link's uploads", () => {
  const link = (maxBodyBytes?: number, expired = false) => ({ link: "k1", label: "website", maxBodyBytes, expired });
  it("tells a link that takes the widget's files as one body from one that does not", () => {
    expect(linkTakesUploads(link(VISITOR_BODY_BYTES))).toBe(true);
    expect(linkTakesUploads(link(16 * 1024 * 1024))).toBe(true);
    expect(linkTakesUploads(link(0))).toBe(false);
    // Made elsewhere with less than uploadBody takes: the widget's large files would be refused.
    expect(linkTakesUploads(link(1024 * 1024))).toBe(false);
  });
  it("does not guess where the node's list says nothing (a cluster before cluster version 1.0.3)", () => {
    expect(linkTakesUploads(link(undefined))).toBeUndefined();
    expect(canAllowUploads(link(undefined))).toBe(false);
  });
  it("offers uploads on a live link that takes less, never on an expired one or one that has them", () => {
    expect(canAllowUploads(link(0))).toBe(true);
    expect(canAllowUploads(link(1024))).toBe(true);
    expect(canAllowUploads(link(0, true))).toBe(false);
    expect(canAllowUploads(link(VISITOR_BODY_BYTES))).toBe(false);
  });
  it("says the cluster lacks it for 409 FEATURE_NOT_ACTIVE or a missing route, and a plain error otherwise", () => {
    expect(linkUploadsUnsupported(refused(409, "FEATURE_NOT_ACTIVE"))).toBe(true);
    expect(linkUploadsUnsupported(refused(405, "METHOD_NOT_ALLOWED"))).toBe(true);
    for (const e of [refused(404, "NOT_FOUND"), refused(403, "FORBIDDEN"), refused(400, "BAD_REQUEST"), new Error("NotAllowedError"), null]) {
      expect(linkUploadsUnsupported(e)).toBe(false);
    }
  });
  it("names sizes as people read them", () => {
    expect(sizeLabel(VISITOR_BODY_BYTES)).toBe("10 MiB");
    expect(sizeLabel(1536 * 1024)).toBe("1.5 MiB");
    expect(sizeLabel(512 * 1024)).toBe("512 KiB");
    expect(sizeLabel(300)).toBe("300 B");
  });
});

describe("follow", () => {
  it("hands frames on while open, and opens again after a drop", async () => {
    const streams = [frames<number>(), frames<number>()];
    let opened = 0;
    const got: number[] = [];
    const modes: StreamMode[] = [];
    const f = follow({
      open: async () => streams[opened++].iterable,
      onFrame: (n) => got.push(n),
      onMode: (m) => modes.push(m),
      sleep: async () => {},
    });
    await tick();
    expect(f.live).toBe(true);
    streams[0].push(1);
    streams[0].push(2);
    await tick();
    streams[0].drop(new Error("connection reset"));
    await tick();
    await tick();
    streams[1].push(3);
    await tick();
    expect(got).toEqual([1, 2, 3]);
    expect(modes).toEqual(["live", "retrying", "live"]);
    f.stop();
  });

  it("gives up for good when the node does not offer it: the caller keeps polling", async () => {
    const open = vi.fn(async () => { throw refused(409, "FEATURE_NOT_ACTIVE"); });
    const f = follow({ open, onFrame: () => {}, sleep: async () => {} });
    await tick();
    await tick();
    expect(f.mode).toBe("unsupported");
    expect(f.live).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("is not live while it cannot open, and keeps trying a passing failure", async () => {
    let n = 0;
    const s = frames<number>();
    const f = follow({
      open: async () => { if (n++ < 2) throw refused(429, "TOO_MANY_VISITS"); return s.iterable; },
      onFrame: () => {},
      sleep: async () => {},
    });
    expect(f.live).toBe(false);
    for (let i = 0; i < 6; i++) await tick();
    expect(n).toBe(3);
    expect(f.live).toBe(true);
    f.stop();
  });
});

describe("visitorPresence", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("says the customer is here and typing on presence, with no typing call", async () => {
    const publish = vi.fn(async (_state: unknown) => {});
    const call = vi.fn(async (_conv: string) => {});
    const p = visitorPresence({ publish, call });
    p.open("7");
    await vi.advanceTimersByTimeAsync(0);
    expect(p.presence).toBe(true);
    p.typed();
    p.typed();
    expect(publish.mock.calls.map((c) => c[0])).toEqual([{ conv: "7", typing: false }, { conv: "7", typing: true }]);
    // The heartbeat keeps the entry; the typing lapses five seconds after the last key.
    await vi.advanceTimersByTimeAsync(5100);
    expect(publish.mock.calls.at(-1)?.[0]).toEqual({ conv: "7", typing: false });
    p.close();
    expect(publish.mock.calls.at(-1)?.[0]).toBe(null);
    const sent = publish.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(publish.mock.calls.length).toBe(sent);
    expect(call).not.toHaveBeenCalled();
  });

  it("types through the desk's call, at most every 4 s, where the node refuses a visitor presence", async () => {
    const publish = vi.fn(async (_state: unknown) => { throw refused(403, "VISITOR_ONLY"); });
    const call = vi.fn(async (_conv: string) => {});
    const p = visitorPresence({ publish, call });
    p.open("7");
    await vi.advanceTimersByTimeAsync(0);
    expect(p.presence).toBe(false);
    p.typed();
    p.typed();
    await vi.advanceTimersByTimeAsync(4100);
    p.typed();
    expect(call.mock.calls).toEqual([["7"], ["7"]]);
    // No heartbeat, nothing more on presence.
    await vi.advanceTimersByTimeAsync(20000);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("falls back for the typing already started when the first answer is a refusal", async () => {
    let refuse: (e: unknown) => void = () => {};
    const publish = vi.fn(() => new Promise((_, reject) => (refuse = reject)));
    const call = vi.fn(async (_conv: string) => {});
    const p = visitorPresence({ publish, call });
    p.open("7");
    p.typed();
    refuse(refused(409, "FEATURE_NOT_ACTIVE"));
    await vi.advanceTimersByTimeAsync(0);
    expect(call).toHaveBeenCalledWith("7");
  });
});

describe("agentsTyping", () => {
  it("names the agents writing a reply in this conversation, never an account", () => {
    const entries = new Map([
      ["acct-1", { conv: "7", writing: "reply", name: "Ada" }],
      ["acct-2", { conv: "8", writing: "reply", name: "Bob" }],
      ["acct-3", { conv: "7", writing: null, name: "Cy" }],
      ["acct-4", { conv: "7", writing: "reply" }],
    ]);
    expect(agentsTyping(entries, "7")).toEqual(["Ada", "Support"]);
  });
});

describe("uploadAll", () => {
  const file = (name: string) => new File(["x"], name);

  it("sends each file as one body where the node takes it", async () => {
    const pieces = vi.fn(async () => "p");
    const caps: { bodies?: boolean } = {};
    const ids = await uploadAll([file("a"), file("b")], { body: async (f) => `body-${f.name}`, pieces, caps });
    expect(ids).toEqual(["body-a", "body-b"]);
    expect(pieces).not.toHaveBeenCalled();
    expect(caps.bodies).toBe(true);
  });

  it("sends them in pieces, and stops trying bodies, where the node refuses a visitor's body", async () => {
    const body = vi.fn(async () => { throw refused(409, "FEATURE_NOT_ACTIVE"); });
    const caps: { bodies?: boolean } = {};
    const ids = await uploadAll([file("a"), file("b")], { body, pieces: async (f) => `pieces-${f.name}`, caps });
    expect(ids).toEqual(["pieces-a", "pieces-b"]);
    expect(body).toHaveBeenCalledTimes(1);
    expect(caps.bodies).toBe(false);
    // The next message goes straight to pieces.
    await uploadAll([file("c")], { body, pieces: async () => "p", caps });
    expect(body).toHaveBeenCalledTimes(1);
  });

  it("sends one file over the link's limit in pieces, and still tries bodies for the next", async () => {
    const body = vi.fn(async (f: File) => { if (f.name === "big") throw refused(413, "TOO_LARGE"); return "body"; });
    const caps: { bodies?: boolean } = {};
    expect(await uploadAll([file("big"), file("small")], { body, pieces: async () => "pieces", caps })).toEqual(["pieces", "body"]);
  });

  it("passes on a refusal pieces would not help with", async () => {
    const body = async () => { throw Object.assign(new Error("Busy"), { code: "Busy" }); };
    await expect(uploadAll([file("a")], { body, pieces: async () => "p", caps: {} })).rejects.toThrow("Busy");
  });

  it("uses pieces alone where the backend has no body call (the devserver before)", async () => {
    expect(await uploadAll([file("a")], { pieces: async () => "p", caps: {} })).toEqual(["p"]);
  });
});
