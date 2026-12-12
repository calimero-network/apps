/**
 * Who is talking, read from the call page (Google Meet, Zoom in the browser,
 * Microsoft Teams on the web). The content script (`src/content/speakers.ts`)
 * runs these readers on the call tab a few times a second and reports changes;
 * the service worker keeps them as a timeline and names each transcript line
 * after whoever was talking for most of it (`nameFor`).
 *
 * Call pages change their markup without notice, so every platform has more
 * than one way in, tried in order:
 * 1. captions, when they are on: each caption block names its speaker, and the
 *    block whose text is growing is the one talking;
 * 2. the platform's own "speaking" marker on a participant tile;
 * 3. (Meet) activity: the speaking tile's audio bars animate, which shows up as
 *    a burst of class/style changes inside that tile.
 */
import type { Platform } from "./platform";

export interface SpeakerSample {
  /** Names talking now (usually one). */
  speaking: string[];
  /** Everyone the page shows in the call, the recorder included. */
  participants: string[];
  /** The recorder's own name, when the page shows it on their tile. */
  self: string | null;
  /**
   * Meet: the signed-in Google account's name. It names the recorder's own
   * lines only; it never takes a participant out of the call's lines, since
   * someone else in the call may go by the same name (or the same account).
   */
  account?: string | null;
  /** Which reader found the speaker: for diagnostics. */
  via: string | null;
  /** Meet: where `self` came from ("self-tile-controls", "people-you", …): for diagnostics. */
  selfVia?: string | null;
}

export interface SpeakerChange {
  at: number;
  names: string[];
}

// ── names ────────────────────────────────────────────────────────────────────

/** Labels a call page puts next to names, and icon ligatures (Material icons are text). */
const NOT_A_NAME =
  /^(you|me|pin|unpin|more|more options|more_vert|mic|mic_off|videocam|videocam_off|keep|keep_off|present_to_all|presentation|presenting|host|co-host|guest|external|muted|unmuted|speaking|raise hand|frame_person|visual_effects|close|\(you\)|\(host\)|\(guest\))$/i;

/**
 * How call pages address the viewer, in the languages Meet ships: Meet's
 * `data-self-name` holds the localized word ("You"), not a name (the chat
 * lookup `[data-self-name="You"]` in steveseguin/social_stream, sources/meets.js;
 * the word list in Vexa-ai/vexa, gmeet-chat.ts). Never a name.
 */
// A filter only, never a source: the recorder is found by structure (the
// self-only controls, Google's account button), in any language. Words that
// are also people's names ("Sen", "Io") are left out on purpose.
const SELF_WORDS = new Set([
  "you", "me", "du", "sie", "ich", "vous", "moi", "tú", "tu", "yo", "vi", "ti", "ty", "jij", "você", "voi",
  "bạn", "вы", "ви", "ты", "ти", "я", "あなた", "您", "你", "당신",
]);
/** "Sam Taylor (Vi)": a self word after a name, in any of those languages. */
const SELF_TAIL = new RegExp(`\\s*\\((${[...SELF_WORDS].join("|")})\\)\\s*$`, "iu");

/** Text Meet, Zoom and Teams put on a shared screen's tile. */
const PRESENTING = /\bpresent(ing|ation)\b|\bscreen ?shar(e|ing)\b|\bsharing (your|their|the) screen\b/i;

/** A display name, tidied: "Eve Parker (Guest)" → "Eve Parker"; null when it is not one. */
export function cleanName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let n = raw.replace(/\s+/g, " ").trim();
  // Meet renders a tile's name twice (shown + for screen readers): "Eve ParkerEve Parker".
  n = n.replace(/^(.{2,}?)\s*\1$/u, "$1");
  n = n.replace(/\s*\((you|host|co-host|guest|external|me|presenting|organi[sz]er)\)\s*$/i, "").trim();
  n = n.replace(SELF_TAIL, "").trim();
  n = n.replace(/^(presentation|screen) (from|by)\s+/i, "").replace(/\s+is presenting$/i, "").trim();
  if (n.length < 1 || n.length > 60) return null;
  if (NOT_A_NAME.test(n) || SELF_WORDS.has(n.toLowerCase())) return null;
  // The screen being shared, not a person: "You are presenting", "Nora (Presentation)", "Stop presenting".
  if (PRESENTING.test(n)) return null;
  // Icon ligatures and ids: lowercase_with_underscores, or no letters at all.
  if (/^[a-z0-9_]+$/.test(n) && n.includes("_")) return null;
  if (!/\p{L}/u.test(n)) return null;
  return n;
}

/** The text an element shows itself (not its children's), trimmed. */
function ownText(el: Element): string {
  let t = "";
  for (const n of Array.from(el.childNodes)) if (n.nodeType === 3) t += n.textContent ?? "";
  return t.replace(/\s+/g, " ").trim();
}

/** The first name-like text inside `root`, in document order. */
export function nameIn(root: Element): string | null {
  const walker = root.ownerDocument.createTreeWalker(root, 1 /* SHOW_ELEMENT */);
  for (let el = walker.currentNode as Element | null; el; el = walker.nextNode() as Element | null) {
    if (el.closest("button, [role=button], [aria-hidden=true], i, svg, style, script")) continue;
    const name = cleanName(ownText(el));
    if (name) return name;
  }
  return null;
}

function unique(names: (string | null | undefined)[]): string[] {
  return [...new Set(names.filter((n): n is string => !!n))];
}

// ── captions ─────────────────────────────────────────────────────────────────

interface CaptionBlock {
  name: string;
  text: string;
}

/**
 * Tracks caption blocks between samples: the speaker is whoever's caption text
 * changed since the last sample (captions grow word by word while someone
 * talks), or appeared new.
 */
export class CaptionTracker {
  private last = new Map<string, string>();
  private lastChange = new Map<string, number>();

  constructor(private readonly holdMs = 1_500) {}

  update(blocks: CaptionBlock[], now: number): string[] {
    const seen = new Map<string, string>();
    for (const b of blocks) seen.set(b.name, `${seen.get(b.name) ?? ""}|${b.text}`);
    for (const [name, text] of seen) {
      if (this.last.get(name) !== text) this.lastChange.set(name, now);
    }
    this.last = seen;
    return [...this.lastChange].filter(([name, at]) => seen.has(name) && now - at <= this.holdMs).map(([n]) => n);
  }
}

/** Meet: the captions region, each block an avatar, a name and the words. */
export function meetCaptions(doc: Document): CaptionBlock[] {
  const region =
    doc.querySelector('[role="region"][aria-label*="aption" i]') ??
    doc.querySelector('div[jsname="dsyhDe"]') ??
    doc.querySelector(".a4cQT");
  if (!region) return [];
  const blocks: CaptionBlock[] = [];
  for (const block of Array.from(region.querySelectorAll(":scope > div, :scope > div > div")).filter((b) => b.children.length >= 2)) {
    const img = block.querySelector("img[alt]");
    const name =
      cleanName(block.querySelector(".KcIKyf, .zs7s8d, [class*='speaker' i]")?.textContent) ??
      cleanName(img?.getAttribute("alt")) ??
      firstShortLine(block);
    if (!name) continue;
    const text = (block.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text.length <= name.length) continue;
    blocks.push({ name, text });
  }
  return blocks;
}

/** The first child line short enough to be a name, when the block has one line for the name and one for the words. */
function firstShortLine(block: Element): string | null {
  for (const child of Array.from(block.querySelectorAll("div, span"))) {
    const t = (child.textContent ?? "").trim();
    if (t && t.length <= 40 && child.children.length === 0) {
      const name = cleanName(t);
      if (name && (block.textContent ?? "").trim().length > t.length + 2) return name;
    }
  }
  return null;
}

/** Teams: live captions, each item an author and its text. */
export function teamsCaptions(doc: Document): CaptionBlock[] {
  const blocks: CaptionBlock[] = [];
  for (const text of Array.from(doc.querySelectorAll('[data-tid="closed-caption-text"]'))) {
    const item = text.closest('.ui-chat__item, [data-tid="closed-caption-message"], li, [role="listitem"]') ?? text.parentElement;
    const name = cleanName(item?.querySelector('[data-tid="author"]')?.textContent);
    if (name) blocks.push({ name, text: (text.textContent ?? "").trim() });
  }
  return blocks;
}

// ── tiles ────────────────────────────────────────────────────────────────────

const MEET_TILE = "[data-participant-id]";

/** The tile `el` belongs to: the innermost participant tile around it. */
function tileOf(el: Element): Element | null {
  return el.closest(MEET_TILE);
}

/**
 * `el` (inside `tile`) is the tile's own, not a nested tile's. Meet nests a
 * tile in another with the same id for the same person, so those are one.
 */
function belongs(el: Element, tile: Element): boolean {
  const inner = tileOf(el);
  return inner === tile || (!!inner && inner.getAttribute("data-participant-id") === tile.getAttribute("data-participant-id"));
}

/** Elements under `tile` matching `selector` that belong to it, not to a tile nested inside it. */
function ownAll(tile: Element, selector: string): Element[] {
  return Array.from(tile.querySelectorAll(selector)).filter((el) => belongs(el, tile));
}

/** The text `tile` shows itself, without the tiles nested in it. */
function tileText(tile: Element): string {
  let t = "";
  const walker = tile.ownerDocument.createTreeWalker(tile, 4 /* SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement && belongs(n.parentElement, tile)) t += ` ${n.textContent ?? ""}`;
  }
  return t.replace(/\s+/g, " ").trim();
}

/**
 * A shared screen's tile. While someone presents, Meet adds a tile for the
 * screen (its own participant id, or the presenter's) and moves everyone else
 * into a strip beside it, sometimes inside that tile. The screen's tile
 * flickers constantly as the picture changes, so it must neither be a speaker
 * nor hide the people around it.
 */
function isPresentation(tile: Element): boolean {
  const id = tile.getAttribute("data-participant-id") ?? "";
  if (/present|screen/i.test(id)) return true;
  if (PRESENTING.test(tile.getAttribute("aria-label") ?? "")) return true;
  if (ownAll(tile, "button, [role=button]").some((b) => /stop presenting|stop sharing/i.test(`${b.getAttribute("aria-label") ?? ""} ${b.textContent ?? ""}`))) return true;
  const label = ownAll(tile, ".zWGUib, .XEazBc")[0]?.textContent ?? "";
  return PRESENTING.test(label) || /^(you are|you're) presenting/i.test(tileText(tile));
}

/** Material icon ligatures: their text is the icon's name ("mic", "devices"), never a person's. */
const ICON = "i, .google-material-icons, .google-symbols, .material-icons-extended, .material-symbols-outlined";

/**
 * The first name-like text in `tile` that is its own (not a nested tile's).
 * Meet's name overlay is a text-only `span.notranslate` (seen live by
 * tomelliot/all-ears, browser/lib/identity/meet.ts); icon ligatures carry
 * `notranslate` too, so a span that is or holds an icon is skipped.
 */
function tileName(tile: Element): string | null {
  for (const el of ownAll(tile, ".zWGUib, .XEazBc, span.notranslate")) {
    if (el.matches(ICON) || el.querySelector(ICON)) continue;
    const name = cleanName(el.textContent);
    if (name) return name;
  }
  const walker = tile.ownerDocument.createTreeWalker(tile, 1 /* SHOW_ELEMENT */);
  for (let el = walker.currentNode as Element | null; el; el = walker.nextNode() as Element | null) {
    if (!belongs(el, tile)) continue;
    if (el.closest(`button, [role=button], [aria-hidden=true], svg, style, script, ${ICON}`)) continue;
    const name = cleanName(ownText(el));
    if (name) return name;
  }
  return null;
}

/**
 * The account's name in a Google account button's label: "Google Account:
 * Eve Parker (eve@example.com)", the words before the colon in the page's
 * language, the address often on its own line. Null for any other label.
 */
export function accountLabelName(label: string | null | undefined): string | null {
  const l = (label ?? "").replace(/\s+/g, " ").trim();
  const withEmail = /^[^:：]{1,40}[:：]\s*(.+?)\s*[(（]?\s*[^\s()@]+@[^\s()（）]+?\s*[)）]?$/u.exec(l);
  if (withEmail) return cleanName(withEmail[1]);
  const english = /^Google Account:\s*(.+)$/i.exec(l);
  return english ? cleanName(english[1]) : null;
}

/**
 * Google's account button: Meet's own pages (the start page and the "Ready to
 * join?" screen) carry Google's bar, whose account button links to
 * accounts.google.com/SignOutOptions and is labelled "Google Account: Name
 * (email)". It is gone once the call starts. Read the same way by
 * synapsetron/online-meeting-agent-assistant (src/shared/meet-user.ts).
 */
const ACCOUNT_BUTTONS = [
  'a[href*="accounts.google.com/SignOutOptions"]',
  'a[aria-label^="Google Account" i]',
  '[aria-label*="Google Account:" i]',
  'a[aria-label*="@"]',
  '[role="button"][aria-label*="@"]',
].join(", ");

/**
 * Meet: the signed-in Google account's name, from Google's account button.
 * Meet shows it before the call, not in it, so the reader keeps what it saw
 * (`ReaderState.account`). Null when no button, or buttons naming different people.
 */
export function meetAccountName(doc: Document): string | null {
  return onlyOne(Array.from(doc.querySelectorAll(ACCOUNT_BUTTONS)).map((el) => accountLabelName(el.getAttribute("aria-label"))));
}

/** "(You)", "(Me)", "(Host, me)", "(Vi)": the mark a participants list puts after the recorder's own name. */
const SELF_MARK = new RegExp(`\\((?:[^()]*,\\s*)?(${[...SELF_WORDS].join("|")})\\)`, "iu");

/** The one name in `names`, or null when there are none or they disagree. */
function onlyOne(names: (string | null | undefined)[]): string | null {
  const all = unique(names);
  return all.length === 1 ? all[0]! : null;
}

/**
 * The recorder's name in a participants list: the entry the page marks
 * "(You)" / "(Me)". Null when no entry, or more than one name, carries it.
 */
function markedInList(doc: Document, items: string, nameOf: (item: Element) => string | null): string | null {
  return onlyOne(markedNames(doc, items, nameOf));
}

function markedNames(doc: Document, items: string, nameOf: (item: Element) => string | null): (string | null)[] {
  return Array.from(doc.querySelectorAll(items))
    .filter((item) => SELF_MARK.test(item.textContent ?? ""))
    .map(nameOf);
}

/**
 * Controls Meet puts only on the recorder's own tile: Reframe (`frame_person`)
 * and Backgrounds and effects (`visual_effects`). Icon names read the same in
 * every language. Seen live on a two-person call by tomelliot/all-ears
 * (browser/lib/identity/meet.ts, SELF_TILE_ICON_NAMES).
 */
const SELF_CONTROLS = new Set(["frame_person", "visual_effects", "background_replace"]);

export interface MeetTile {
  name: string;
  tile: Element;
  /** The tile has the controls only the recorder's own tile has. */
  controls: boolean;
  /** The tile's text marks it "(You)" (the People panel's rows are tiles too). */
  you: boolean;
  /** The tile carries `data-self-name` (some builds: every tile does, so it is a mark only when some tiles don't). */
  marked: boolean;
}

/** The recorder's name and the source that gave it (for diagnostics). */
export interface SelfName {
  name: string | null;
  via: string | null;
}

/**
 * Meet: the recorder's name as the call shows it, from every source the page
 * may have, in order:
 * 1. `self-tile-controls`: the tile with the self-only controls (`SELF_CONTROLS`);
 * 2. `tile-you`, `people-you`: the tile or People panel row marked "(You)"
 *    (present while the panel is mounted);
 * 3. `self-name-value`: a `data-self-name` value that is a name (older reports),
 *    never the word "You" it holds on today's Meet;
 * 4. `self-name-tile`: the one person whose tiles carry `data-self-name`, when
 *    others' don't.
 * A source naming different people says nothing; sources naming different
 * people name no one: a wrong name is worse than none.
 */
export function meetSelf(doc: Document, tiles: MeetTile[]): SelfName {
  const ids = (list: MeetTile[]) => new Set(list.map((t) => t.tile.getAttribute("data-participant-id")));
  const marked = tiles.filter((t) => t.marked);
  const markMeansSelf = marked.length > 0 && (ids(marked).size < ids(tiles).size || ids(tiles).size === 1);
  const sources: [string, (string | null)[]][] = [
    ["self-tile-controls", tiles.filter((t) => t.controls).map((t) => t.name)],
    ["tile-you", tiles.filter((t) => t.you).map((t) => t.name)],
    ["people-you", markedNames(doc, '[role="listitem"]', (item) => cleanName(item.getAttribute("aria-label")) ?? nameIn(item))],
    ["self-name-value", Array.from(doc.querySelectorAll("[data-self-name]")).map((el) => cleanName(el.getAttribute("data-self-name")))],
    ["self-name-tile", markMeansSelf ? marked.map((t) => t.name) : []],
  ];
  const found = sources.map(([via, names]) => [via, onlyOne(names)] as const).filter((f): f is readonly [string, string] => !!f[1]);
  const name = onlyOne(found.map(([, n]) => n));
  if (!found.length) return { name: null, via: null };
  return name ? { name, via: found.map(([via]) => via).join("+") } : { name: null, via: "disagree" };
}

/** Meet: the recorder's name as the call shows it (`meetSelf`). */
export function meetSelfName(doc: Document, tiles: MeetTile[]): string | null {
  return meetSelf(doc, tiles).name;
}

/** Meet: participant tiles, and the marks that may say which is the recorder's. */
export function meetTiles(doc: Document): MeetTile[] {
  const out: MeetTile[] = [];
  for (const tile of Array.from(doc.querySelectorAll(MEET_TILE))) {
    // A tile inside a tile with the same id is the same person (Meet nests them).
    const outer = tile.parentElement ? tileOf(tile.parentElement) : null;
    if (outer && outer.getAttribute("data-participant-id") === tile.getAttribute("data-participant-id")) continue;
    if (isPresentation(tile)) continue;
    const name = tileName(tile);
    if (!name) continue;
    out.push({
      name,
      tile,
      controls: ownAll(tile, ICON).some((i) => SELF_CONTROLS.has((i.textContent ?? "").trim())),
      you: SELF_MARK.test(tileText(tile)),
      marked: tile.hasAttribute("data-self-name") || ownAll(tile, "[data-self-name]").length > 0,
    });
  }
  return out;
}

const cut = (s: string | null | undefined, n: number) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim().replace(/[^\s()<>"]+@[^\s()<>"]+/g, "<email>");
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/**
 * Meet, for diagnostics when no source names the recorder: what the reader
 * looked at, small and without anything said in the call. Per tile: the end
 * of its id, its `data-self-name` value, aria-label, icon names and name-like
 * spans (names); the People rows marked as the recorder; the account buttons'
 * labels (addresses masked).
 */
export function meetSelfProbe(doc: Document): string {
  const all = Array.from(doc.querySelectorAll(MEET_TILE));
  const parts = [`tiles=${all.length}`, `data-self-name=${doc.querySelectorAll("[data-self-name]").length}`];
  for (const tile of all.slice(0, 8)) {
    const id = (tile.getAttribute("data-participant-id") ?? "").slice(-6);
    const attrs = Array.from(tile.attributes)
      .map((a) => a.name)
      .filter((n) => n.startsWith("data-") || n === "role")
      .join(",");
    const icons = unique(ownAll(tile, ICON).map((i) => cut(i.textContent, 20))).slice(0, 8).join(",");
    const spans = unique(ownAll(tile, "span.notranslate, .zWGUib, .XEazBc").filter((s) => !s.querySelector(ICON)).map((s) => cut(s.textContent, 30))).slice(0, 3);
    const selfAttr = tile.querySelector("[data-self-name]")?.getAttribute("data-self-name") ?? tile.getAttribute("data-self-name");
    parts.push(
      `[${tile.tagName.toLowerCase()} …${id} attrs=${attrs} self-name=${selfAttr === null || selfAttr === undefined ? "-" : JSON.stringify(cut(selfAttr, 20))} aria=${JSON.stringify(cut(tile.getAttribute("aria-label"), 40))} icons=${icons} names=${JSON.stringify(spans)} you=${SELF_MARK.test(tileText(tile))}]`,
    );
  }
  const rows = Array.from(doc.querySelectorAll('[role="listitem"]'));
  const mine = rows.filter((r) => SELF_MARK.test(r.textContent ?? "")).map((r) => cut(r.getAttribute("aria-label"), 40));
  parts.push(`listitems=${rows.length} marked=${JSON.stringify(mine.slice(0, 3))}`);
  const buttons = Array.from(doc.querySelectorAll(ACCOUNT_BUTTONS)).map((b) => `${b.tagName.toLowerCase()}:${cut(b.getAttribute("aria-label"), 50)}`);
  parts.push(`account-buttons=${JSON.stringify(buttons.slice(0, 3))}`);
  return parts.join(" ").slice(0, 2_000);
}

/** The named tile a busy element belongs to: itself, else the innermost named tile around it. */
function namedTile<T extends { tile: Element }>(tiles: T[], busy: Element): T | undefined {
  const exact = tiles.find((t) => t.tile === busy);
  if (exact) return exact;
  let best: T | undefined;
  for (const t of tiles) if (t.tile.contains(busy) && (!best || best.tile.contains(t.tile))) best = t;
  return best;
}

/** Zoom web client: the active speaker's name. */
export function zoomSpeaking(doc: Document): string[] {
  const selectors = [
    ".speaker-active-container__video-frame .video-avatar__avatar-name",
    ".speaker-active-container__video-frame .video-avatar__avatar-footer",
    ".speaker-bar-container__video-frame--active .video-avatar__avatar-name",
    ".gallery-video-container__video-frame--active .video-avatar__avatar-name",
    "[class*='video-frame--active'] [class*='avatar-name']",
    "[class*='video-frame--active'] [class*='avatar-footer']",
  ];
  return unique(selectors.flatMap((s) => Array.from(doc.querySelectorAll(s)).map((e) => cleanName(e.textContent))));
}

export function zoomParticipants(doc: Document): string[] {
  return unique(
    Array.from(doc.querySelectorAll(".video-avatar__avatar-name, [class*='avatar-name'], .participants-item__display-name")).map((e) =>
      cleanName(e.textContent),
    ),
  );
}

/** Zoom web client: the recorder's name, from the participants list's entry marked "(Me)". */
export function zoomSelfName(doc: Document): string | null {
  return markedInList(doc, ".participants-item__item-layout", (item) => cleanName(item.querySelector(".participants-item__display-name")?.textContent));
}

/** Teams: the recorder's name, from the roster's entry marked "(You)". */
export function teamsSelfName(doc: Document): string | null {
  return markedInList(doc, '[role="treeitem"], [role="listitem"]', (item) =>
    cleanName(item.querySelector('[data-tid="participant-name"], [data-tid="roster-participant-name"]')?.textContent),
  );
}

/** Teams: tiles whose voice-level outline is lit. */
export function teamsSpeaking(doc: Document): string[] {
  const names: (string | null)[] = [];
  for (const ring of Array.from(doc.querySelectorAll('[data-tid="voice-level-stream-outline"]'))) {
    const cls = ring.getAttribute("class") ?? "";
    if (!/vdi-frame-occlusion|speaking/i.test(cls)) continue;
    names.push(teamsTileName(ring));
  }
  for (const el of Array.from(doc.querySelectorAll('[data-is-speaking="true"], [data-tid="speaking-indicator"]'))) names.push(teamsTileName(el));
  return unique(names);
}

function teamsTileName(el: Element): string | null {
  const tile = el.closest('[data-cid="calling-participant-stream"], [data-tid*="participant"], [data-stream-type]') ?? el.parentElement;
  if (!tile) return null;
  return (
    cleanName(tile.querySelector('[data-tid="participant-name"], [data-tid="calling-participant-name"]')?.textContent) ??
    cleanName((tile.getAttribute("aria-label") ?? "").split(",")[0]) ??
    nameIn(tile)
  );
}

export function teamsParticipants(doc: Document): string[] {
  return unique(
    Array.from(doc.querySelectorAll('[data-cid="calling-participant-stream"], [data-tid="participant-name"]')).map((e) =>
      e.matches('[data-tid="participant-name"]') ? cleanName(e.textContent) : cleanName((e.getAttribute("aria-label") ?? "").split(",")[0]),
    ),
  );
}

// ── activity (Meet) ──────────────────────────────────────────────────────────

/**
 * Counts class/style changes per tile over a short window. Meet animates the
 * speaking tile's audio bars by swapping classes many times a second, and a
 * silent tile barely changes, so the busiest tile above a threshold is talking.
 */
export class ActivityTracker {
  private hits: { at: number; tile: Element }[] = [];

  constructor(
    private readonly windowMs = 700,
    private readonly threshold = 4,
  ) {}

  record(target: Node, now: number, tileSelector = "[data-participant-id]"): void {
    const el = target.nodeType === 1 ? (target as Element) : target.parentElement;
    if (!el || el.tagName === "VIDEO" || el.tagName === "CANVAS") return;
    const tile = el.closest(tileSelector);
    if (tile) this.hits.push({ at: now, tile });
  }

  busiest(now: number): Element[] {
    this.hits = this.hits.filter((h) => now - h.at <= this.windowMs);
    const counts = new Map<Element, number>();
    for (const h of this.hits) counts.set(h.tile, (counts.get(h.tile) ?? 0) + 1);
    return [...counts].filter(([, n]) => n >= this.threshold).sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }
}

// ── one reading ──────────────────────────────────────────────────────────────

export interface ReaderState {
  captions: CaptionTracker;
  activity: ActivityTracker;
  /**
   * Meet: the Google account's name, kept from the first page that showed it:
   * the account button is on the "Ready to join?" screen, not in the call.
   */
  account: string | null;
}

export function newReaderState(): ReaderState {
  return { captions: new CaptionTracker(), activity: new ActivityTracker(), account: null };
}

/** Who is talking on `doc` now, by the first reader that knows. */
export function readSpeakers(doc: Document, platform: Platform, state: ReaderState, now: number): SpeakerSample {
  if (platform === "meet") {
    const tiles = meetTiles(doc);
    // One tile is the recorder's. When the page marks several, the mark is not
    // telling who the recorder is: naming none beats leaving a person out.
    const { name: self, via: selfVia } = meetSelf(doc, tiles);
    state.account = meetAccountName(doc) ?? state.account;
    const account = state.account;
    const participants = unique(tiles.map((t) => t.name));
    const fromCaptions = state.captions.update(meetCaptions(doc), now);
    if (fromCaptions.length) return { speaking: fromCaptions, participants, self, account, selfVia, via: "meet-captions" };
    const busy = state.activity.busiest(now);
    const speaking = unique(busy.map((b) => namedTile(tiles, b)?.name)).slice(0, 2);
    return { speaking, participants, self, account, selfVia, via: speaking.length ? "meet-tiles" : null };
  }
  if (platform === "teams") {
    const participants = teamsParticipants(doc);
    const fromCaptions = state.captions.update(teamsCaptions(doc), now);
    const self = teamsSelfName(doc);
    if (fromCaptions.length) return { speaking: fromCaptions, participants, self, via: "teams-captions" };
    const speaking = teamsSpeaking(doc);
    return { speaking, participants, self, via: speaking.length ? "teams-tiles" : null };
  }
  if (platform === "zoom") {
    const speaking = zoomSpeaking(doc);
    return { speaking, participants: zoomParticipants(doc), self: zoomSelfName(doc), via: speaking.length ? "zoom-active" : null };
  }
  return { speaking: [], participants: [], self: null, via: null };
}

// ── naming lines ─────────────────────────────────────────────────────────────

/** How far a line may reach past its ends to find its speaker: the page's marker lags the voice a little. */
export const SLACK_MS = 400;

/**
 * The name for a line spoken from `from` to `to` (wall-clock ms): whoever the
 * timeline shows talking for most of it, the recorder (`self`) left out for
 * the call's audio. A call with one other person names that person when the
 * timeline is silent. "" when nobody can be named.
 */
/** How far back the last speaker still names a line nobody clearly held, ms. */
const RECENT_MS = 1_000;

export function nameFor(
  timeline: readonly SpeakerChange[],
  from: number,
  to: number,
  options: { exclude?: string | null | readonly (string | null)[]; participants?: readonly string[] } = {},
): string {
  const a = from - SLACK_MS;
  const b = Math.max(to, from) + SLACK_MS;
  // The recorder, under every name we know for them: their lines come from the mic, not the call.
  const mine = new Set((Array.isArray(options.exclude) ? options.exclude : [options.exclude]).filter((n): n is string => !!n));
  const time = new Map<string, number>();
  for (let i = 0; i < timeline.length; i++) {
    const entry = timeline[i]!;
    const start = Math.max(a, entry.at);
    const end = Math.min(b, timeline[i + 1]?.at ?? b);
    if (end <= start) continue;
    for (const name of entry.names) {
      if (mine.has(name)) continue;
      time.set(name, (time.get(name) ?? 0) + (end - start));
    }
  }
  const best = [...time].sort((x, y) => y[1] - x[1])[0];
  if (best && best[1] >= Math.min(600, (b - a) * 0.2)) return best[0];
  // Two talking at once: the indicator flickers and nobody holds it long. The
  // one who held it most is still a better guess than no name; failing that,
  // whoever was speaking just before it began.
  if (best && best[1] >= 150) return best[0];
  for (let i = timeline.length - 1; i >= 0; i--) {
    const entry = timeline[i]!;
    if (entry.at > b) continue;
    const ended = timeline[i + 1]?.at ?? b;
    if (ended < a - RECENT_MS) break;
    const name = entry.names.find((n) => !mine.has(n));
    if (name) return name;
  }
  const others = (options.participants ?? []).filter((p) => !mine.has(p));
  return others.length === 1 ? others[0]! : "";
}

/** Adds a change to the timeline when the names differ from the last entry; keeps it bounded. */
export function pushChange(timeline: SpeakerChange[], change: SpeakerChange, max = 20_000): SpeakerChange[] {
  const last = timeline.at(-1);
  const same = last && last.names.length === change.names.length && last.names.every((n, i) => n === change.names[i]);
  if (same) return timeline;
  const next = [...timeline, change];
  return next.length > max ? next.slice(next.length - max) : next;
}
