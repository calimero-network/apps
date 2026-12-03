import { asPlatform, formatClock, formatWhen, platformName, type Platform } from "./transcript";

/**
 * A shared excerpt: a few transcript lines anyone can read without an account.
 *
 * Nothing is stored anywhere. The excerpt is JSON, deflated where the browser
 * can (`CompressionStream`), base64url-encoded and put in the link's fragment
 * (`…/#/s/<payload>`). Browsers never send a fragment to a server, so the
 * lines only ever exist in the link and in the browsers that open it.
 *
 * What goes in is only what the person chose: the lines' text, and optionally
 * speaker names, the title and date, timestamps and the call platform. Never
 * ids, account keys, call links or audio — the schema has no place for them,
 * and `decodeExcerpt` refuses anything it does not know.
 */

/** The payload format; a link from a newer release says so instead of rendering wrong. */
export const EXCERPT_VERSION = 1;
/** At most this many lines in one link. */
export const MAX_LINES = 200;
/** At most this many characters of payload: links much longer break in chat apps and mail. */
export const MAX_ENCODED = 12_000;
/** Decompressed JSON is never read past this (a crafted link cannot make the page inflate gigabytes). */
const MAX_JSON_BYTES = 512 * 1024;
const MAX_TEXT = 4_000;
const MAX_TITLE = 200;
const MAX_NAME = 80;
const MAX_SPEAKERS = 64;
const MAX_MS = 1_000 * 60 * 60 * 24 * 7;
/** Payload prefixes: `z` deflate-raw, `j` plain JSON (a browser without CompressionStream). */
const DEFLATED = "z";
const PLAIN = "j";

export interface ExcerptSpeaker {
  /** Absent when names were left out: the page says "Speaker 1". */
  name?: string;
  /** Index into the speaker palette (`speakerColor`), as the meeting page coloured them. */
  color: number;
}

export interface ExcerptLine {
  /** Index into `speakers`. */
  s: number;
  /** Start, in ms from the beginning of the call; absent when timestamps were left out. */
  t?: number;
  /** What was said. */
  x: string;
}

export interface Excerpt {
  v: typeof EXCERPT_VERSION;
  title?: string;
  /** When the call started, epoch ms. */
  at?: number;
  platform?: Platform;
  speakers: ExcerptSpeaker[];
  lines: ExcerptLine[];
}

export interface ShareInclude {
  names: boolean;
  /** Meeting title and date. */
  title: boolean;
  timestamps: boolean;
  platform: boolean;
}

export const DEFAULT_INCLUDE: ShareInclude = { names: true, title: true, timestamps: true, platform: true };

/** One line as the meeting page holds it. */
export interface SourceLine {
  startMs: number;
  text: string;
  /** Stable speaker key (`speakerKey`). */
  label: string;
}

/**
 * The excerpt for `lines` (in the order given) with only what `include` allows.
 * `nameOf` and `colorOf` are the meeting page's: the shared page reads the same.
 */
export function buildExcerpt({
  meeting,
  lines,
  nameOf,
  colorOf,
  include,
}: {
  meeting: { title: string; startedAt: string | number; platform: string };
  lines: readonly SourceLine[];
  nameOf: (label: string) => string;
  colorOf: (label: string) => number;
  include: ShareInclude;
}): Excerpt {
  const speakers: ExcerptSpeaker[] = [];
  const index = new Map<string, number>();
  const out: ExcerptLine[] = [];
  for (const line of lines) {
    let s = index.get(line.label);
    if (s === undefined) {
      s = speakers.length;
      index.set(line.label, s);
      const color = clampColor(colorOf(line.label));
      const name = include.names ? clip(nameOf(line.label), MAX_NAME) : "";
      speakers.push(name ? { name, color } : { color });
    }
    const x = clip(line.text, MAX_TEXT);
    out.push(include.timestamps ? { s, t: Math.max(0, Math.min(MAX_MS, Math.round(line.startMs))), x } : { s, x });
  }
  const excerpt: Excerpt = { v: EXCERPT_VERSION, speakers, lines: out };
  if (include.title) {
    const title = clip(meeting.title, MAX_TITLE);
    if (title) excerpt.title = title;
    const at = Number(meeting.startedAt);
    if (Number.isFinite(at) && at > 0) excerpt.at = Math.round(at);
  }
  if (include.platform) excerpt.platform = asPlatform(meeting.platform);
  return excerpt;
}

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return [...t].length > max ? [...t].slice(0, max).join("") : t;
}

function clampColor(n: number): number {
  return Number.isInteger(n) && n >= 0 && n < 8 ? n : 7;
}

// ── encode / decode ────────────────────────────────────────────────────────

export class ExcerptError extends Error {
  constructor(
    message: string,
    /** `too-long`: too many lines or too big a link; `newer`: made by a newer Sylence; `broken`: anything else. */
    readonly kind: "too-long" | "newer" | "broken" | "unsupported",
  ) {
    super(message);
    this.name = "ExcerptError";
  }
}

const canDeflate = () => typeof CompressionStream === "function" && typeof DecompressionStream === "function";

/**
 * The excerpt as a link payload. Throws `ExcerptError("too-long")` past
 * `MAX_LINES` lines or `MAX_ENCODED` characters.
 */
export async function encodeExcerpt(excerpt: Excerpt, { compress = canDeflate() }: { compress?: boolean } = {}): Promise<string> {
  if (excerpt.lines.length > MAX_LINES) {
    throw new ExcerptError(`A link holds at most ${MAX_LINES} lines; ${excerpt.lines.length} are selected.`, "too-long");
  }
  // Re-validated, so a link the app makes is always one it can open.
  const checked = validateExcerpt(JSON.parse(JSON.stringify(excerpt)) as unknown);
  const json = new TextEncoder().encode(JSON.stringify(checked));
  const payload = compress ? DEFLATED + toBase64Url(await pipe(json, new CompressionStream("deflate-raw"))) : PLAIN + toBase64Url(json);
  if (payload.length > MAX_ENCODED) {
    throw new ExcerptError("These lines make too long a link. Select fewer lines, or leave something out.", "too-long");
  }
  return payload;
}

/** The excerpt in a link payload, validated. Throws `ExcerptError` for anything else. */
export async function decodeExcerpt(payload: string): Promise<Excerpt> {
  // A little slack over MAX_ENCODED for links made by browsers that could not compress.
  if (!payload || payload.length > MAX_ENCODED * 2 || !/^[zj][A-Za-z0-9_-]+$/.test(payload)) {
    throw new ExcerptError("This link is incomplete or was changed.", "broken");
  }
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(payload.slice(1));
  } catch {
    throw new ExcerptError("This link is incomplete or was changed.", "broken");
  }
  if (payload[0] === DEFLATED) {
    if (typeof DecompressionStream !== "function") {
      throw new ExcerptError("This browser cannot open compressed links. Try a current Chrome, Edge, Firefox or Safari.", "unsupported");
    }
    try {
      bytes = await pipe(bytes, new DecompressionStream("deflate-raw"), MAX_JSON_BYTES);
    } catch {
      throw new ExcerptError("This link is incomplete or was changed.", "broken");
    }
  } else if (bytes.length > MAX_JSON_BYTES) {
    throw new ExcerptError("This link is incomplete or was changed.", "broken");
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ExcerptError("This link is incomplete or was changed.", "broken");
  }
  return validateExcerpt(data);
}

/** `data` as an `Excerpt`, or `ExcerptError`: exact keys, types and bounds only. */
export function validateExcerpt(data: unknown): Excerpt {
  const bad = (): never => {
    throw new ExcerptError("This link is incomplete or was changed.", "broken");
  };
  if (!isRecord(data)) return bad();
  if (typeof data.v === "number" && Number.isInteger(data.v) && data.v > EXCERPT_VERSION) {
    throw new ExcerptError("This excerpt was shared from a newer version of Sylence. Reload the page to open it.", "newer");
  }
  if (data.v !== EXCERPT_VERSION) return bad();
  onlyKeys(data, ["v", "title", "at", "platform", "speakers", "lines"], bad);
  const out: Excerpt = { v: EXCERPT_VERSION, speakers: [], lines: [] };
  if (data.title !== undefined) {
    if (!isText(data.title, MAX_TITLE) || !data.title) return bad();
    out.title = data.title;
  }
  if (data.at !== undefined) {
    if (typeof data.at !== "number" || !Number.isSafeInteger(data.at) || data.at <= 0) return bad();
    out.at = data.at;
  }
  if (data.platform !== undefined) {
    if (typeof data.platform !== "string" || asPlatform(data.platform) !== data.platform) return bad();
    out.platform = data.platform as Platform;
  }
  if (!Array.isArray(data.speakers) || data.speakers.length > MAX_SPEAKERS) return bad();
  for (const sp of data.speakers as unknown[]) {
    if (!isRecord(sp)) return bad();
    onlyKeys(sp, ["name", "color"], bad);
    if (typeof sp.color !== "number" || clampColor(sp.color) !== sp.color) return bad();
    if (sp.name !== undefined && (!isText(sp.name, MAX_NAME) || !sp.name)) return bad();
    out.speakers.push(sp.name === undefined ? { color: sp.color } : { name: sp.name as string, color: sp.color });
  }
  if (!Array.isArray(data.lines) || data.lines.length === 0 || data.lines.length > MAX_LINES) return bad();
  for (const line of data.lines as unknown[]) {
    if (!isRecord(line)) return bad();
    onlyKeys(line, ["s", "t", "x"], bad);
    if (typeof line.s !== "number" || !Number.isInteger(line.s) || line.s < 0 || line.s >= out.speakers.length) return bad();
    if (line.t !== undefined && (typeof line.t !== "number" || !Number.isInteger(line.t) || line.t < 0 || line.t > MAX_MS)) return bad();
    if (!isText(line.x, MAX_TEXT)) return bad();
    out.lines.push(line.t === undefined ? { s: line.s, x: line.x as string } : { s: line.s, t: line.t, x: line.x as string });
  }
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isText(v: unknown, max: number): v is string {
  return typeof v === "string" && [...v].length <= max;
}

function onlyKeys(o: Record<string, unknown>, keys: readonly string[], bad: () => never): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) bad();
}

/** `bytes` through a (de)compression stream; refuses output past `limit` bytes. */
async function pipe(bytes: Uint8Array, transform: CompressionStream | DecompressionStream, limit = Infinity): Promise<Uint8Array> {
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes);
      c.close();
    },
  });
  const reader = source.pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error("too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ── links and text ─────────────────────────────────────────────────────────

/**
 * The public link for a payload: this page's own origin and release path, so
 * it opens the same Sylence (a local dev origin gives a local link).
 */
export function shareUrl(payload: string, origin: string, base: string): string {
  const path = base.startsWith("/") ? base : `/${base}`;
  return `${origin}${path.endsWith("/") ? path : `${path}/`}#/s/${payload}`;
}

/** A speaker's name in an excerpt: theirs, or "Speaker N" when names were left out. */
export function excerptName(excerpt: Excerpt, s: number): string {
  return excerpt.speakers[s]?.name ?? `Speaker ${s + 1}`;
}

/** The excerpt as plain text: a heading, then `[0:12] Eve: …` per line. */
export function excerptText(excerpt: Excerpt): string {
  const head = [excerpt.title, excerpt.at ? formatWhen(excerpt.at) : "", excerpt.platform ? platformName(excerpt.platform) : ""].filter(Boolean);
  const body = excerpt.lines.map((l) => `${l.t !== undefined ? `[${formatClock(l.t)}] ` : ""}${excerptName(excerpt, l.s)}: ${l.x}`);
  return [...(head.length ? [head.join(" · "), ""] : []), ...body].join("\n");
}

/** "Eve Stone" → "ES", "Speaker 2" → "S2", "Others" → "O". */
export function faceInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return [...words[0]!][0]!.toUpperCase();
  return ([...words[0]!][0]! + [...words[1]!][0]!).toUpperCase();
}

// ── selecting lines ────────────────────────────────────────────────────────

/**
 * A click on line `seq` while selecting. Plain: toggles it, and it becomes the
 * anchor. With Shift and an anchor in `order` (the lines as shown): every line
 * from the anchor to `seq` takes the anchor's state.
 */
export function selectLine(
  state: { selected: ReadonlySet<number>; anchor: number | null },
  order: readonly number[],
  seq: number,
  shift: boolean,
): { selected: Set<number>; anchor: number } {
  const selected = new Set(state.selected);
  const from = state.anchor === null ? -1 : order.indexOf(state.anchor);
  const to = order.indexOf(seq);
  if (shift && from >= 0 && to >= 0) {
    const on = selected.has(state.anchor!);
    const [a, b] = from <= to ? [from, to] : [to, from];
    for (const s of order.slice(a, b + 1)) {
      if (on) selected.add(s);
      else selected.delete(s);
    }
    return { selected, anchor: state.anchor! };
  }
  if (selected.has(seq)) selected.delete(seq);
  else selected.add(seq);
  return { selected, anchor: seq };
}
