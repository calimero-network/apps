import { ConfirmCancelled, ConfirmPromptBlocked, newVisitorSeed } from "@calimero-network/mero-js";
import type { SharedExcerpt, SharedLine } from "../generated/client";
import type { MeroSylenceClient } from "../sylenceApi";
import { formatClock, formatWhen, platformName } from "./transcript";

/**
 * A shared excerpt: lines someone picked from a meeting, stored in the
 * workspace, that anyone with its address can read without an account.
 *
 * The workspace has one share link, one of core's public links of the app
 * instance, which its owner turns on with a passkey (`lib/shareLinks.ts`).
 * A share is a snapshot the contract keeps (`shareLines`), with a random id;
 * its address is `<origin><base>#/s/<appId>/<token>/<shareId>`. A browser
 * never sends the fragment to the server that serves the page, so the token
 * and the id reach only the cluster. The reader's page calls the workspace as
 * the link's anonymous visitor and can call one method, `sharedExcerpt`.
 * Core limits each visitor's calls a minute; the contract limits how many
 * shares an account makes.
 */

/** At most this many lines in one share (the contract's limit). */
export const MAX_LINES = 500;
/** Lines one `sharedLines` page holds (the contract's most). */
export const PAGE_LINES = 200;
/** Shares one account may make in a clock hour (the contract's limit). */
export const SHARES_PER_HOUR = 30;
/** After each share, the Share button rests this long. */
export const SHARE_COOLDOWN_MS = 3_000;
/** After core's `429`, the reader's Try again waits this long. */
export const RETRY_AFTER_MS = 60_000;
/** The label core keeps on the workspace's share link. */
export const SHARE_LINK_LABEL = "Sylence shared excerpts";
/** Calls one reader may make through the share link a minute. */
export const SHARE_LINK_RATE = 30;

/** How long a new share lives. */
export const SHARE_LIFETIMES = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 0, label: "Until stopped" },
] as const;

export interface ShareInclude {
  names: boolean;
  timestamps: boolean;
}

export const DEFAULT_INCLUDE: ShareInclude = { names: true, timestamps: true };

/** One line as the meeting page holds it. */
export interface SourceLine {
  seq: number;
  startMs: number;
  text: string;
  /** Stable speaker key (`speakerKey`). */
  label: string;
}

export type { SharedLine };

/** A share as its page shows it: the heading and every line. */
export interface Excerpt {
  title: string;
  platform: string;
  startedAt: string;
  /** How the sharer is named; may be empty. */
  sharedBy: string;
  /** Epoch ms as a string; "0" until stopped. */
  expiresAt: string;
  /** Who spoke, in the order they first did; a line's `voice` indexes it. */
  speakers: string[];
  lines: SharedLine[];
}

/**
 * What the contract will store for `lines`, worked out here for the dialog's
 * preview: call order, speakers numbered by who spoke first, "Speaker N" when
 * names are left out, no minute when times are.
 */
export function previewExcerpt({
  meeting,
  lines,
  nameOf,
  include,
}: {
  meeting: { title: string; startedAt: string | number; platform: string };
  lines: readonly SourceLine[];
  nameOf: (label: string) => string;
  include: ShareInclude;
}): Excerpt {
  const keys: string[] = [];
  const speakers: string[] = [];
  const out: SharedLine[] = [...lines]
    .sort((a, b) => a.startMs - b.startMs || a.seq - b.seq)
    .map((line) => {
      let voice = keys.indexOf(line.label);
      if (voice < 0) {
        voice = keys.push(line.label) - 1;
        speakers.push(include.names ? nameOf(line.label) : `Speaker ${voice + 1}`);
      }
      return { voice, startMs: include.timestamps ? line.startMs : null, text: line.text };
    });
  return { title: meeting.title, platform: meeting.platform, startedAt: String(meeting.startedAt), sharedBy: "", expiresAt: "0", speakers, lines: out };
}

/** A speaker's name in an excerpt. */
export function speakerOf(excerpt: Pick<Excerpt, "speakers">, voice: number): string {
  return excerpt.speakers[voice] ?? `Speaker ${voice + 1}`;
}

/**
 * Reads share `shareId` as the link's visitor: its heading, then its lines a
 * page at a time, one call after another (500 lines are three calls).
 */
export async function loadExcerpt(
  client: Pick<MeroSylenceClient, "sharedExcerpt" | "sharedLines">,
  shareId: string,
): Promise<Excerpt> {
  const head: SharedExcerpt = await client.sharedExcerpt({ shareId });
  const lines: SharedLine[] = [];
  while (lines.length < head.lines) {
    const page = await client.sharedLines({ shareId, offset: lines.length, limit: PAGE_LINES });
    if (!page.length) break;
    lines.push(...page);
  }
  return {
    title: head.title,
    platform: head.platform,
    startedAt: head.startedAt,
    sharedBy: head.sharedBy,
    expiresAt: head.expiresAt,
    speakers: head.speakers,
    lines,
  };
}

/** The indexes of the lines whose text or speaker holds `query` (any case), among the speakers not hidden. */
export function filterLines(excerpt: Excerpt, query: string, hidden: ReadonlySet<number> = new Set()): number[] {
  const q = query.trim().toLocaleLowerCase();
  const out: number[] = [];
  excerpt.lines.forEach((line, i) => {
    if (hidden.has(line.voice)) return;
    if (q && !line.text.toLocaleLowerCase().includes(q) && !speakerOf(excerpt, line.voice).toLocaleLowerCase().includes(q)) return;
    out.push(i);
  });
  return out;
}

/** `text` cut where it holds `query` (any case): the pieces to wrap in `<mark>` are `hit`. */
export function markParts(text: string, query: string): { text: string; hit: boolean }[] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [{ text, hit: false }];
  const lower = text.toLocaleLowerCase();
  const parts: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (let i = lower.indexOf(q); i >= 0 && q.length; i = lower.indexOf(q, at)) {
    if (i > at) parts.push({ text: text.slice(at, i), hit: false });
    parts.push({ text: text.slice(i, i + q.length), hit: true });
    at = i + q.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}

/** The excerpt as plain text: a heading, then `[0:12] Eve: …` per line. */
export function excerptText(excerpt: Excerpt): string {
  const at = Number(excerpt.startedAt);
  const head = [excerpt.title, at > 0 ? formatWhen(at) : "", platformName(excerpt.platform)].filter(Boolean);
  const body = excerpt.lines.map((l) => `${l.startMs !== null ? `[${formatClock(l.startMs)}] ` : ""}${speakerOf(excerpt, l.voice)}: ${l.text}`);
  return [...(head.length ? [head.join(" · "), ""] : []), ...body].join("\n");
}

/** "Eve Stone" → "ES", "Speaker 2" → "S2", "Others" → "O". */
export function faceInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return [...words[0]!][0]!.toUpperCase();
  return ([...words[0]!][0]! + [...words[1]!][0]!).toUpperCase();
}

// ── addresses ──────────────────────────────────────────────────────────────

export interface ShareTarget {
  /** The workspace: an app instance id. */
  app: string;
  /** The share link's token. */
  token: string;
  /** The share: 16 bytes, hex. */
  shareId: string;
}

const APP_ID = /^[A-Za-z0-9_-]{1,64}$/;
// A token is `pl_` and 32 bytes, base64url; it travels in a `vis1.` bearer
// split on dots, so it never holds one.
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const SHARE_ID = /^[0-9a-f]{32}$/;

/** A share's address: this page's own origin and release path, so it opens the same Sylence. */
export function shareUrl(target: ShareTarget, origin: string, base: string): string {
  const path = base.startsWith("/") ? base : `/${base}`;
  return `${origin.replace(/\/+$/, "")}${path.endsWith("/") ? path : `${path}/`}#/s/${target.app}/${target.token}/${target.shareId}`;
}

/** The target in what follows `#/s/`, or null for anything that is not a whole one. */
export function parseShareParts(parts: readonly string[]): ShareTarget | null {
  if (parts.length !== 3) return null;
  const [app, token, shareId] = parts as [string, string, string];
  if (!APP_ID.test(app) || !TOKEN.test(token) || !SHARE_ID.test(shareId)) return null;
  return { app, token, shareId };
}

// ── refusals ───────────────────────────────────────────────────────────────

const statusOf = (e: unknown) => (e as { status?: unknown } | null)?.status;
const codeOf = (e: unknown) => {
  const c = (e as { code?: unknown; body?: { code?: unknown } } | null) ?? null;
  return typeof c?.code === "string" ? c.code : typeof c?.body?.code === "string" ? c.body.code : "";
};
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type ReaderRefusal = { kind: "gone" | "rate" | "offline" | "other"; message: string };

/** What a reader is told when the excerpt does not open, in their words rather than the cluster's. */
export function readerRefusal(e: unknown): ReaderRefusal {
  const status = statusOf(e);
  // Core's per-visitor rate (`429 TOO_MANY_VISITS`).
  if (status === 429 || /TOO_MANY_VISITS/.test(codeOf(e))) {
    return { kind: "rate", message: "Too many tries, wait a minute." };
  }
  // The contract's one word for an unknown, stopped or expired share; core's
  // 401 for a revoked or expired link, 403 for anything a link may not do.
  if (/no longer works/i.test(messageOf(e)) || status === 401 || status === 403 || status === 404) {
    return { kind: "gone", message: "This link no longer works. Ask whoever shared it for a new one." };
  }
  if (e instanceof TypeError) return { kind: "offline", message: "Could not reach Sylence. Check your connection and try again." };
  return { kind: "other", message: "This excerpt could not be opened right now." };
}

/** The workspace's code is older than this page: the method is not in it yet (`UnknownMethod`). */
export function isOutdatedWorkspace(e: unknown): boolean {
  return /unknown ?method/i.test(codeOf(e)) || /unknown ?method/i.test(messageOf(e));
}

/** Shown while a workspace still runs an older Sylence: Calimero Cloud updates it. */
export const WORKSPACE_UPDATING = "This workspace is being updated by Calimero Cloud. Try again in a few minutes.";

/** What a member is told when sharing, or turning it on, is refused. */
export function shareRefusal(e: unknown): string {
  if (isOutdatedWorkspace(e)) return WORKSPACE_UPDATING;
  const status = statusOf(e);
  const code = codeOf(e);
  const why = messageOf(e);
  if (e instanceof ConfirmCancelled) return "The passkey step was cancelled; nothing changed.";
  if (e instanceof ConfirmPromptBlocked) return "The browser blocked the passkey prompt. Click to try again.";
  if (code === "PUBLIC_LINKS_OFF" || (status === 409 && /PUBLIC_LINKS_OFF|public links/i.test(why))) {
    return "Public links are off for this organization; its owner can allow them in Calimero Home.";
  }
  if (code === "FEATURE_NOT_ACTIVE" || /FEATURE_NOT_ACTIVE/.test(why)) {
    return "This Calimero cluster does not support public links yet.";
  }
  if (status === 403 && !(e as { appCode?: unknown }).appCode) {
    return "Only someone who manages this workspace's access can turn public sharing on.";
  }
  if (status === 429) return "Too many tries, wait a minute.";
  if (/this hour/.test(why)) return `You have shared ${SHARES_PER_HOUR} times this hour. Try again later.`;
  return why.charAt(0).toUpperCase() + why.slice(1);
}

// ── how often this browser shares ──────────────────────────────────────────

const HOUR_MS = 3_600_000;
let sharedAt: number[] = [];

/** Shares made from this page in the current clock hour (the contract counts the same way). */
export function sharesThisHour(now = Date.now()): number {
  const hour = Math.floor(now / HOUR_MS);
  sharedAt = sharedAt.filter((t) => Math.floor(t / HOUR_MS) === hour);
  return sharedAt.length;
}

export function noteShare(now = Date.now()): void {
  sharesThisHour(now);
  sharedAt.push(now);
}

/** For tests. */
export function resetShareCount(): void {
  sharedAt = [];
}

// ── the reader's key ───────────────────────────────────────────────────────

const SEED_KEY = "sylence/visitor-seed";

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * This browser's visitor seed, kept in local storage so a reader stays one
 * visitor across visits (core counts its rate per visitor); new when there is
 * none or no storage.
 */
export function visitorSeed(storage: Pick<Storage, "getItem" | "setItem"> | null = safeLocalStorage()): Uint8Array {
  try {
    const kept = storage?.getItem(SEED_KEY);
    if (kept && /^[0-9a-f]{64}$/.test(kept)) return Uint8Array.from(kept.match(/../g)!, (b) => parseInt(b, 16));
  } catch {
    // No storage: a new visitor each visit.
  }
  const seed = newVisitorSeed();
  try {
    storage?.setItem(SEED_KEY, hex(seed));
  } catch {
    // Kept for this visit only.
  }
  return seed;
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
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
