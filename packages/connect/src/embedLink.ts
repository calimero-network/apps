/**
 * Showing a sheet or a board in a Hyperfeed Docs document, in the browser. The
 * document's page makes an embed id (`newEmbed`) and opens the other app's page;
 * there the person picks what to show, and that app's contract sends it under
 * the id. This page never reads the other app: everyone who opens the document
 * sees what was sent to it.
 */
import { openQuery } from "./openAt";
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

/**
 * A copied link that shows a sheet or a board in a document by being pasted
 * there. It opens the place for whoever can reach it, like any address of the
 * app; the ticket that lets a document show it is in the fragment, which a
 * browser never sends to a server.
 */
export interface ShownLink {
  /** The app instance the sheet or board is. */
  app: string;
  /** The place in it, or empty. */
  item: string;
  /** The secret the app's contract gave (`makeEmbedLink`). */
  ticket: string;
}

const TICKET_HASH = "#show-ticket=";
const TICKET = /^[0-9a-f]{48}$/;
const APP_ID = /^[A-Za-z0-9_-]{1,128}$/;
const BOARD_PATH = /\/boards\/([^/]+)\/?$/;
const MAX_LINK = 2048;

/** The address of `app` on its own page: `page` is that app's root, `/` at the end. */
export function placeUrl(page: string, pkg: string, { app, item }: { app: string; item: string }): string {
  return page + (pkg === DESIGN_PACKAGE ? `boards/${encodeURIComponent(app)}` : openQuery({ app, item }));
}

export const shownLink = (page: string, pkg: string, link: ShownLink): string =>
  placeUrl(page, pkg, link) + TICKET_HASH + link.ticket;

/**
 * What `text` links to, when it is exactly one such link of `pkg` on one of its
 * `origins`; `null` for anything else, an ordinary address of the app included.
 */
export function parseShownLink(text: string, pkg: string, origins: readonly string[]): ShownLink | null {
  const raw = text.trim();
  if (raw.length > MAX_LINK || /\s/.test(raw) || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (!origins.includes(url.origin) || url.username || url.password || !url.hash.startsWith(TICKET_HASH)) return null;
  const ticket = url.hash.slice(TICKET_HASH.length);
  const app = pkg === DESIGN_PACKAGE ? BOARD_PATH.exec(url.pathname)?.[1] : url.searchParams.get("open");
  if (!app || !APP_ID.test(app) || !TICKET.test(ticket)) return null;
  return { app, item: url.searchParams.get("item") ?? "", ticket };
}

/** `link` without what lets a document show it: the plain address, safe to keep and show. */
export function withoutTicket(link: string): string {
  const at = link.indexOf(TICKET_HASH);
  return at < 0 ? link : link.slice(0, at);
}

/** The app's page, first thing: takes the ticket off its address, since to a page it means nothing. */
export function dropTicket(loc: Location = window.location, history: History = window.history): void {
  if (loc.hash.startsWith(TICKET_HASH)) history.replaceState(history.state, "", loc.pathname + loc.search);
}
