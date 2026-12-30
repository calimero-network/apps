/**
 * Showing a sheet or a board in a Hyperfeed Docs document, in the browser. The
 * document's page makes an embed id (`newEmbed`) and opens the other app's page;
 * there the person picks what to show, and that app's contract sends it under
 * the id. This page never reads the other app: everyone who opens the document
 * sees what was sent to it.
 */
import { askOpener, capturePageMark, dropPageMark, offerTo, pageMarked, type Asked, type Peer, type Win } from "./pageLink";

export const DOCS_PACKAGE = "com.calimero.mero-drive-docs";
export const SHEETS_PACKAGE = "com.calimero.mero-sheets";
export const DESIGN_PACKAGE = "com.calimero.mero-design";

/** What Docs adds to the other app's address to pick something for a document. */
export const EMBED_HASH = "#show-in-docs";
/** The `sessionStorage` key of a tab opened to pick something for a document. */
export const EMBED_KEY = "calimero:show-in-docs";
const KIND = "embed";

/** The place in a document, as its page introduces it. */
export interface EmbedOffer {
  /** The Docs instance the embed is in. */
  docs: string;
  embed: string;
  /** Its organization: only an app of the same one can send to it. */
  org: string;
  /** The document's title, to show. */
  document: string;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Docs' page: offers the place to the page in `popup`, and hears when something was picked, by its name. */
export function offerEmbed(
  popup: Peer,
  origins: readonly string[],
  offer: EmbedOffer,
  onPicked: (name: string) => void,
  signal: AbortSignal,
  win?: Win,
): void {
  offerTo(KIND, popup, origins, offer, (d) => onPicked(text(d.name)), signal, win);
}

/** The other app's page: the place its opener offers, or `null` when no page of Docs' answers. */
export function askForEmbed(opener: Peer, origins: readonly string[], waitMs?: number, win?: Win): Promise<Asked<EmbedOffer> | null> {
  const read = (d: Record<string, unknown>) =>
    text(d.docs) && text(d.embed) && text(d.org)
      ? { docs: text(d.docs), embed: text(d.embed), org: text(d.org), document: text(d.document) }
      : null;
  return askOpener(KIND, opener, origins, read, waitMs, win);
}

export const captureEmbed = () => capturePageMark(EMBED_HASH, EMBED_KEY);
export const embedPending = () => pageMarked(EMBED_KEY);
export const dropEmbed = () => dropPageMark(EMBED_KEY);
