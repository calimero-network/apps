import { describe, expect, it, vi } from "vitest";
import { CalimeroError, ConfirmCancelled } from "@calimero-network/mero-js";
import {
  excerptText,
  faceInitials,
  filterLines,
  loadExcerpt,
  markParts,
  MAX_LINES,
  noteShare,
  parseShareParts,
  previewExcerpt,
  readerRefusal,
  resetShareCount,
  selectLine,
  shareRefusal,
  SHARES_PER_HOUR,
  sharesThisHour,
  shareUrl,
  visitorSeed,
  type Excerpt,
  type SourceLine,
} from "./share";

const meeting = { title: "Roadmap review", startedAt: "1764763200000", platform: "zoom" };
const lines: SourceLine[] = [
  { seq: 4, startMs: 61_000, text: "Yes, the roadmap first.", label: "n:sam" },
  { seq: 1, startMs: 0, text: "Shall we start?", label: "you" },
  { seq: 7, startMs: 90_000, text: "Agreed.", label: "you" },
];
const names: Record<string, string> = { you: "Alex", "n:sam": "Sam" };
const nameOf = (l: string) => names[l] ?? l;

const TOKEN = "pl_" + "A".repeat(43);
const SHARE = "0123456789abcdef0123456789abcdef";

describe("the preview", () => {
  it("is what the contract stores: call order, speakers by who spoke first", () => {
    const ex = previewExcerpt({ meeting, lines, nameOf, include: { names: true, timestamps: true } });
    expect(ex.speakers).toEqual(["Alex", "Sam"]);
    expect(ex.lines).toEqual([
      { voice: 0, startMs: 0, text: "Shall we start?" },
      { voice: 1, startMs: 61_000, text: "Yes, the roadmap first." },
      { voice: 0, startMs: 90_000, text: "Agreed." },
    ]);
    expect(ex.title).toBe("Roadmap review");
  });

  it("numbers speakers and drops minutes when they are left out", () => {
    const ex = previewExcerpt({ meeting, lines, nameOf, include: { names: false, timestamps: false } });
    expect(ex.speakers).toEqual(["Speaker 1", "Speaker 2"]);
    expect(ex.lines.every((l) => l.startMs === null)).toBe(true);
  });

  it("reads as plain text", () => {
    const ex = previewExcerpt({ meeting, lines, nameOf, include: { names: true, timestamps: true } });
    const text = excerptText(ex);
    expect(text.split("\n")[0]).toMatch(/^Roadmap review · .+ · Zoom$/);
    expect(text).toContain("[1:01] Sam: Yes, the roadmap first.");
  });
});

describe("addresses", () => {
  it("are short: origin, release path, workspace, token and share id in the fragment", () => {
    const url = shareUrl({ app: "KTjVV79cWHJgWutwUiJLMA", token: TOKEN, shareId: SHARE }, "https://s.example.com", "/0.0.7/");
    expect(url).toBe(`https://s.example.com/0.0.7/#/s/KTjVV79cWHJgWutwUiJLMA/${TOKEN}/${SHARE}`);
    expect(url.length).toBeLessThan(160);
    expect(shareUrl({ app: "a", token: TOKEN, shareId: SHARE }, "https://x.io/", "")).toBe(`https://x.io/#/s/a/${TOKEN}/${SHARE}`);
  });

  it("parse only whole, well-formed ones", () => {
    expect(parseShareParts(["app1", TOKEN, SHARE])).toEqual({ app: "app1", token: TOKEN, shareId: SHARE });
    for (const parts of [
      [],
      ["app1", TOKEN],
      ["app1", TOKEN, SHARE, "x"],
      ["app 1", TOKEN, SHARE],
      ["app1", "short", SHARE],
      ["app1", "pl_has.dots.in.it.xxxxxx", SHARE],
      ["app1", TOKEN, SHARE.toUpperCase()],
      ["app1", TOKEN, SHARE.slice(1)],
      ["a".repeat(65), TOKEN, SHARE],
    ]) {
      expect(parseShareParts(parts)).toBeNull();
    }
  });
});

const excerpt: Excerpt = {
  title: "Sync",
  platform: "meet",
  startedAt: "1",
  sharedBy: "",
  expiresAt: "0",
  speakers: ["Alex", "Sam Lee"],
  lines: [
    { voice: 0, startMs: 0, text: "Budget is fine" },
    { voice: 1, startMs: 1, text: "The BUDGET needs a review" },
    { voice: 1, startMs: 2, text: "Ship it" },
  ],
};

describe("search", () => {
  it("matches text or speaker, any case, among the speakers shown", () => {
    expect(filterLines(excerpt, "")).toEqual([0, 1, 2]);
    expect(filterLines(excerpt, "budget")).toEqual([0, 1]);
    expect(filterLines(excerpt, "  sam ")).toEqual([1, 2]);
    expect(filterLines(excerpt, "budget", new Set([0]))).toEqual([1]);
    expect(filterLines(excerpt, "", new Set([0, 1]))).toEqual([]);
    expect(filterLines(excerpt, "nothing")).toEqual([]);
  });

  it("marks every match, keeping the text's own case", () => {
    expect(markParts("The BUDGET and budget", "budget")).toEqual([
      { text: "The ", hit: false },
      { text: "BUDGET", hit: true },
      { text: " and ", hit: false },
      { text: "budget", hit: true },
    ]);
    expect(markParts("plain", " ")).toEqual([{ text: "plain", hit: false }]);
  });
});

describe("reading a share", () => {
  it("reads the heading, then the lines in pages of 200, one call after another", async () => {
    const all = Array.from({ length: MAX_LINES }, (_, i) => ({ voice: 0, startMs: i, text: `line ${i}` }));
    const pages: [number, number][] = [];
    const client = {
      sharedExcerpt: vi.fn(async () => ({ ...excerpt, sharedAt: "1", lines: all.length })),
      sharedLines: vi.fn(async ({ offset, limit }: { shareId: string; offset: number; limit: number }) => {
        pages.push([offset, limit]);
        return all.slice(offset, offset + limit);
      }),
    };
    const ex = await loadExcerpt(client as never, SHARE);
    expect(pages).toEqual([
      [0, 200],
      [200, 200],
      [400, 200],
    ]);
    expect(ex.lines).toHaveLength(500);
    expect(ex.lines[499]!.text).toBe("line 499");
  });

  it("stops at an empty page", async () => {
    const client = {
      sharedExcerpt: async () => ({ ...excerpt, sharedAt: "1", lines: 300 }),
      sharedLines: vi.fn(async ({ offset }: { offset: number }) => (offset === 0 ? excerpt.lines : [])),
    };
    const ex = await loadExcerpt(client as never, SHARE);
    expect(ex.lines).toHaveLength(3);
    expect(client.sharedLines).toHaveBeenCalledTimes(2);
  });
});

describe("refusals", () => {
  it("tell a reader whether to wait, give up or retry", () => {
    expect(readerRefusal(new CalimeroError(429, "TOO_MANY_VISITS", "slow down")).kind).toBe("rate");
    expect(readerRefusal(new Error("this link no longer works")).kind).toBe("gone");
    expect(readerRefusal(new CalimeroError(401, "UNAUTHENTICATED", "revoked")).kind).toBe("gone");
    expect(readerRefusal(new TypeError("fetch failed")).kind).toBe("offline");
    expect(readerRefusal(new Error("boom")).kind).toBe("other");
  });

  it("tell a member why sharing was refused", () => {
    expect(shareRefusal(new CalimeroError(409, "PUBLIC_LINKS_OFF", "off"))).toBe(
      "Public links are off for this organization; its owner can allow them in Calimero Home.",
    );
    expect(shareRefusal(new CalimeroError(403, "FORBIDDEN", "no"))).toMatch(/manages this workspace's access/);
    expect(shareRefusal(new ConfirmCancelled())).toMatch(/cancelled/);
    expect(shareRefusal(new Error("you have shared 30 times this hour; try again later"))).toBe(
      `You have shared ${SHARES_PER_HOUR} times this hour. Try again later.`,
    );
    expect(shareRefusal(new Error("no such meeting"))).toBe("No such meeting");
  });
});

describe("shares this hour", () => {
  it("counts per clock hour", () => {
    resetShareCount();
    const hour = 3_600_000 * 500_000;
    noteShare(hour + 10);
    noteShare(hour + 20);
    expect(sharesThisHour(hour + 30)).toBe(2);
    expect(sharesThisHour(hour + 3_600_000)).toBe(0);
    resetShareCount();
  });
});

describe("the reader's key", () => {
  it("keeps one seed per browser under Sylence's own key", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const a = visitorSeed(storage);
    expect([...kept.keys()]).toEqual(["sylence/visitor-seed"]);
    expect(visitorSeed(storage)).toEqual(a);
    expect(visitorSeed(null)).toHaveLength(32);
  });
});

describe("selecting lines", () => {
  const order = [10, 11, 12, 13, 14];
  const none = { selected: new Set<number>(), anchor: null };

  it("toggles one line at a time", () => {
    const a = selectLine(none, order, 11, false);
    expect([...a.selected]).toEqual([11]);
    expect(a.anchor).toBe(11);
    const b = selectLine(a, order, 11, false);
    expect([...b.selected]).toEqual([]);
  });

  it("selects a range with Shift, either direction, in shown order", () => {
    const a = selectLine(none, order, 11, false);
    const b = selectLine(a, order, 14, true);
    expect([...b.selected].sort()).toEqual([11, 12, 13, 14]);
    const c = selectLine(selectLine(none, order, 13, false), order, 10, true);
    expect([...c.selected].sort()).toEqual([10, 11, 12, 13]);
  });

  it("clears a range when the anchor was cleared", () => {
    let st = selectLine(none, order, 10, false);
    st = selectLine(st, order, 14, true);
    st = selectLine(st, order, 12, false); // clears 12, anchor 12
    st = selectLine(st, order, 14, true);
    expect([...st.selected].sort()).toEqual([10, 11]);
  });

  it("toggles with Shift when there is no anchor in view", () => {
    const st = selectLine({ selected: new Set(), anchor: 99 }, order, 12, true);
    expect([...st.selected]).toEqual([12]);
  });
});

describe("initials", () => {
  it("takes one or two letters", () => {
    expect(faceInitials("Eve Stone")).toBe("ES");
    expect(faceInitials("Speaker 2")).toBe("S2");
    expect(faceInitials("alex")).toBe("A");
    expect(faceInitials("  ")).toBe("?");
  });
});

describe("isOutdatedWorkspace", () => {
  it("knows an UnknownMethod answer and says the workspace is being updated", async () => {
    const { isOutdatedWorkspace, shareRefusal } = await import("./share");
    const e = Object.assign(new Error("UnknownMethod: shareLinkStatus"), { code: "UnknownMethod" });
    expect(isOutdatedWorkspace(e)).toBe(true);
    expect(shareRefusal(e)).toBe("This workspace is being updated by Calimero Cloud. Try again in a few minutes.");
    expect(isOutdatedWorkspace(new Error("this link no longer works"))).toBe(false);
  });
});
