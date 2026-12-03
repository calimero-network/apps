import { describe, expect, it } from "vitest";
import {
  buildExcerpt,
  decodeExcerpt,
  DEFAULT_INCLUDE,
  encodeExcerpt,
  EXCERPT_VERSION,
  ExcerptError,
  excerptText,
  faceInitials,
  MAX_ENCODED,
  MAX_LINES,
  selectLine,
  shareUrl,
  toBase64Url,
  type Excerpt,
  type SourceLine,
} from "./share";

const meeting = { title: "Weekly sync — Ünïcødé 🚀", startedAt: "1764763200000", platform: "meet" };
const names: Record<string, string> = { you: "Eve", "n:john": "John", others: "Others" };
const colors: Record<string, number> = { you: 0, "n:john": 1, others: 7 };
const lines: SourceLine[] = [
  { startMs: 0, text: "Morning all 👋", label: "you" },
  { startMs: 65_000, text: "Zdravo, ça va? 日本語もOK", label: "n:john" },
  { startMs: 3_725_000, text: "Sam will send the deck", label: "you" },
];
const build = (include = DEFAULT_INCLUDE, from = lines) =>
  buildExcerpt({ meeting, lines: from, nameOf: (l) => names[l] ?? l, colorOf: (l) => colors[l] ?? 7, include });

const plain = (data: unknown) => "j" + toBase64Url(new TextEncoder().encode(JSON.stringify(data)));

describe("building an excerpt", () => {
  it("keeps only the chosen fields, and never ids, keys, links or audio", () => {
    const full = build();
    expect(full).toEqual({
      v: EXCERPT_VERSION,
      title: meeting.title,
      at: 1764763200000,
      platform: "meet",
      speakers: [
        { name: "Eve", color: 0 },
        { name: "John", color: 1 },
      ],
      lines: [
        { s: 0, t: 0, x: "Morning all 👋" },
        { s: 1, t: 65_000, x: "Zdravo, ça va? 日本語もOK" },
        { s: 0, t: 3_725_000, x: "Sam will send the deck" },
      ],
    });
    const bare = build({ names: false, title: false, timestamps: false, platform: false });
    expect(bare).toEqual({
      v: EXCERPT_VERSION,
      speakers: [{ color: 0 }, { color: 1 }],
      lines: [
        { s: 0, x: "Morning all 👋" },
        { s: 1, x: "Zdravo, ça va? 日本語もOK" },
        { s: 0, x: "Sam will send the deck" },
      ],
    });
    expect(Object.keys(full).sort()).toEqual(["at", "lines", "platform", "speakers", "title", "v"]);
  });

  it("reads as plain text with names and timestamps", () => {
    const text = excerptText(build());
    expect(text).toContain(meeting.title);
    expect(text).toContain("[0:00] Eve: Morning all 👋");
    expect(text).toContain("[1:05] John: Zdravo");
    expect(text).toContain("[1:02:05] Eve: Sam will send the deck");
    expect(excerptText(build({ ...DEFAULT_INCLUDE, names: false, timestamps: false, title: false, platform: false }))).toBe(
      "Speaker 1: Morning all 👋\nSpeaker 2: Zdravo, ça va? 日本語もOK\nSpeaker 1: Sam will send the deck",
    );
  });
});

describe("encoding and decoding", () => {
  it("round-trips unicode, compressed and not", async () => {
    const excerpt = build();
    const z = await encodeExcerpt(excerpt);
    expect(z.startsWith("z")).toBe(true);
    expect(z).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await decodeExcerpt(z)).toEqual(excerpt);
    const j = await encodeExcerpt(excerpt, { compress: false });
    expect(j.startsWith("j")).toBe(true);
    expect(await decodeExcerpt(j)).toEqual(excerpt);
  });

  it("refuses more than the line limit, and too long a link", async () => {
    const many = Array.from({ length: MAX_LINES + 1 }, (_, i) => ({ startMs: i * 1000, text: `line ${i}`, label: "you" }));
    await expect(encodeExcerpt(build(DEFAULT_INCLUDE, many))).rejects.toMatchObject({ kind: "too-long" });
    await expect(encodeExcerpt(build(DEFAULT_INCLUDE, many.slice(0, MAX_LINES)))).resolves.toMatch(/^z/);
    // Random-ish text does not compress: 200 lines of it overflow the link.
    let seed = 7;
    const noise = () =>
      Array.from({ length: 400 }, () => String.fromCharCode(33 + ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % 90))).join("");
    const big = Array.from({ length: 60 }, (_, i) => ({ startMs: i, text: noise(), label: "you" }));
    const err = await encodeExcerpt(build(DEFAULT_INCLUDE, big)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExcerptError);
    expect((err as ExcerptError).kind).toBe("too-long");
    expect(MAX_ENCODED).toBeLessThanOrEqual(12_000);
  });

  it("refuses broken and tampered links", async () => {
    const good = await encodeExcerpt(build());
    const broken = async (p: string) => {
      const e = await decodeExcerpt(p).catch((x: unknown) => x);
      expect(e, p.slice(0, 40)).toBeInstanceOf(ExcerptError);
      return (e as ExcerptError).kind;
    };
    expect(await broken("")).toBe("broken");
    expect(await broken("x" + good.slice(1))).toBe("broken");
    expect(await broken(good.slice(0, good.length / 2))).toBe("broken");
    expect(await broken(good.slice(0, 10) + (good[10] === "A" ? "B" : "A") + good.slice(11))).toBe("broken");
    expect(await broken("z" + "A".repeat(MAX_ENCODED * 2))).toBe("broken");
    expect(await broken("j<script>")).toBe("broken");
    expect(await broken(plain("not an object"))).toBe("broken");

    const base: Excerpt = build();
    // Fields the schema does not know: ids, call links, account keys.
    expect(await broken(plain({ ...base, id: "aa11" }))).toBe("broken");
    expect(await broken(plain({ ...base, url: "https://meet.google.com/abc" }))).toBe("broken");
    expect(await broken(plain({ ...base, speakers: [{ name: "Eve", color: 0, account: "ed25519:x" }, base.speakers[1]] }))).toBe("broken");
    expect(await broken(plain({ ...base, lines: [{ s: 0, x: "hi", audio: "blob" }] }))).toBe("broken");
    // Wrong types and bounds.
    expect(await broken(plain({ ...base, v: 0 }))).toBe("broken");
    expect(await broken(plain({ ...base, lines: [] }))).toBe("broken");
    expect(await broken(plain({ ...base, lines: [{ s: 5, x: "hi" }] }))).toBe("broken");
    expect(await broken(plain({ ...base, lines: [{ s: 0, t: -1, x: "hi" }] }))).toBe("broken");
    expect(await broken(plain({ ...base, lines: [{ s: 0, x: 42 }] }))).toBe("broken");
    expect(await broken(plain({ ...base, speakers: [{ color: 9 }] }))).toBe("broken");
    expect(await broken(plain({ ...base, platform: "javascript:alert(1)" }))).toBe("broken");
    expect(await broken(plain({ ...base, title: "x".repeat(201) }))).toBe("broken");
    // A newer format says so.
    expect(await broken(plain({ ...base, v: EXCERPT_VERSION + 1 }))).toBe("newer");
  });

  it("keeps markup as text", async () => {
    const evil = build(DEFAULT_INCLUDE, [{ startMs: 0, text: '<img src=x onerror="alert(1)"> & </p>', label: "you" }]);
    const back = await decodeExcerpt(await encodeExcerpt(evil));
    expect(back.lines[0]!.x).toBe('<img src=x onerror="alert(1)"> & </p>');
  });
});

describe("the link", () => {
  it("uses the page's own origin and release path, with the excerpt in the fragment", () => {
    expect(shareUrl("zABC", "https://sylence.example.com", "/0.0.7/")).toBe("https://sylence.example.com/0.0.7/#/s/zABC");
    expect(shareUrl("zABC", "http://localhost:5173", "/")).toBe("http://localhost:5173/#/s/zABC");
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
