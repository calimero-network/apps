/**
 * Whether the call in a recorded tab has ended: the person left, the host
 * ended it, or the tab moved on to another page. Read by the speaker reader
 * in the call tab (src/content/speakers.ts) and by the service worker on a tab
 * address change; Sylence then asks whether to stop the recording, it never
 * stops on its own.
 */
import { detectPlatform, isInCall, type Platform } from "./platform";

/** Words each call page shows once its call is over. Lowercase, matched in the page's visible text. */
export const ENDED_PHRASES: Record<Platform, readonly string[]> = {
  meet: ["you left the meeting", "you've left the meeting", "the meeting has ended", "you were removed from the meeting", "return to home screen"],
  teams: ["the call has ended", "call ended", "you left the meeting", "you have left the meeting"],
  zoom: ["this meeting has been ended", "the meeting has been ended by host", "you have left the meeting", "meeting has ended"],
  other: [],
};

/** Whether `text` (the page's visible text) says the call is over. */
export function saysEnded(platform: Platform, text: string): boolean {
  const t = text.toLowerCase().replace(/\s+/g, " ");
  return ENDED_PHRASES[platform].some((p) => t.includes(p));
}

/**
 * Whether the tab left the call: `before` was a call and `after` is not the
 * same call (another meeting, the platform's home page, or another site).
 */
export function leftCall(before: string | null | undefined, after: string | null | undefined): boolean {
  if (!before || !after || !isInCall(before)) return false;
  if (!isInCall(after)) return true;
  try {
    const a = new URL(before);
    const b = new URL(after);
    if (a.hostname !== b.hostname) return true;
    // Teams changes its address inside a call: only its page's words say the call ended.
    if (detectPlatform(before) === "teams") return false;
    return a.pathname.replace(/\/+$/, "") !== b.pathname.replace(/\/+$/, "");
  } catch {
    return false;
  }
}

/** The page's call is over, read from its document. */
export function callEnded(doc: Document, href: string): boolean {
  const platform = detectPlatform(href);
  if (platform === "other") return false;
  const text = doc.body?.innerText ?? doc.body?.textContent ?? "";
  // Only a short page: an ended call shows a small screen, a live one a full meeting UI whose chat may quote these words.
  return text.length < 4_000 && saysEnded(platform, text);
}

/** How long a call page that showed people must show none before the call counts as over. */
export const NO_TILES_MS = 4_000;

/**
 * Whether the call is over, in any page language: its ended screen's words
 * (English only), or a Meet page that showed people's tiles and has shown none
 * for {@link NO_TILES_MS} (Meet's ended screen has no tiles, whatever its
 * language). A page that never showed a tile (still joining) is not over.
 */
export class EndWatch {
  private sawTiles = false;
  private noTilesSince: number | null = null;

  update(now: number, tiles: number, saysOver: boolean): boolean {
    if (tiles > 0) {
      this.sawTiles = true;
      this.noTilesSince = null;
    } else if (this.sawTiles && this.noTilesSince === null) {
      this.noTilesSince = now;
    }
    const tilesGone = this.noTilesSince !== null && now - this.noTilesSince >= NO_TILES_MS;
    return saysOver || tilesGone;
  }
}
