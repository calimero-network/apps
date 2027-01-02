/**
 * Showing a sheet or a board in a Hyperfeed Docs document, in the browser. The
 * document's page makes an embed id (`newEmbed`) and opens the other app's page;
 * there the person picks what to show, and that app's contract sends it under
 * the id. With an address of a sheet or a board pasted in the document, that
 * page opens at the address and sends what it names without asking again. This
 * page never reads the other app: everyone who opens the document sees what was
 * sent to it.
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
  /** The place to send without asking ({@link placeKey}): the one whose address the person pasted. */
  at?: string;
  /** Asks first even so: `at` came with the document, and whoever opens this did not paste it. */
  ask?: boolean;
}

/** What came of an offer: the name of what the document shows, or why it shows nothing. */
export type EmbedAnswer = { name: string } | { failed: string };

const MAX_REASON = 300; // of another app's words shown in a document

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Docs' page: offers the place to the page in `popup`, and hears what came of it. */
export function offerEmbed(
  popup: Peer,
  origins: readonly string[],
  offer: EmbedOffer,
  onAnswer: (answer: EmbedAnswer) => void,
  signal: AbortSignal,
  win?: Win,
): void {
  const answer = (d: Record<string, unknown>) =>
    onAnswer(text(d.failed) ? { failed: text(d.failed).slice(0, MAX_REASON) } : { name: text(d.name) });
  offerTo(KIND, popup, origins, offer, answer, signal, win);
}

/** The other app's page: the place its opener offers, or `null` when no page of Docs' answers. */
export function askForEmbed(opener: Peer, origins: readonly string[], waitMs?: number, win?: Win): Promise<Asked<EmbedOffer> | null> {
  const read = (d: Record<string, unknown>) =>
    text(d.docs) && text(d.embed) && text(d.org)
      ? { docs: text(d.docs), embed: text(d.embed), org: text(d.org), document: text(d.document), ...(text(d.at) && { at: text(d.at) }), ...(d.ask === true && { ask: true }) }
      : null;
  return askOpener(KIND, opener, origins, read, waitMs, win);
}

export const captureEmbed = () => capturePageMark(EMBED_HASH, EMBED_KEY);
export const embedPending = () => pageMarked(EMBED_KEY);
export const dropEmbed = () => dropPageMark(EMBED_KEY);

/** The address of `app` on its own page: `page` is that app's root, `/` at the end. */
export function placeUrl(page: string, pkg: string, { app, item }: { app: string; item: string }): string {
  return page + (pkg === DESIGN_PACKAGE ? `boards/${encodeURIComponent(app)}` : openQuery({ app, item }));
}

/**
 * A place in Sheets or Design, as the address bar names it. It grants nothing:
 * whoever opens it sees only what they already reach.
 */
export interface AppPlace {
  /** The app instance: the workbook or the board. */
  app: string;
  /** The sheet, or empty. */
  item: string;
  /** The cells, such as `A1:C5`, or empty. */
  range: string;
}

/** Compares places: Docs asks for one, and the other page sends only that one. */
export const placeKey = ({ app, item, range }: AppPlace): string => `${app}/${item}/${range}`;

const SHEETS_ROUTE = "mero-sheets";
const SHEET_PATH = /\/mero-sheets\/([\w-]{1,128})(?:\/([\w-]{1,128}))?\/?$/;
const BOARD_PATH = /\/(?:boards|teams\/[^/]+\/projects)\/([\w-]{1,128})\/?$/;
const ID = /^[\w-]{1,128}$/;
const RANGE = /^[A-Z]{1,3}[0-9]{1,7}(?::[A-Z]{1,3}[0-9]{1,7})?$/;
const MAX_ADDRESS = 2048;

/** The route of a sheet in Hyperfeed Sheets, query included. Ids and ranges need no escaping, so it stays readable. */
export const sheetPath = ({ app, item, range }: AppPlace): string =>
  `/${SHEETS_ROUTE}/${app}${item && `/${item}`}${range && `?range=${range}`}`;

/** The place in Hyperfeed Sheets a path and query name; `null` for any other address of the app. */
export function readSheetPath(pathname: string, search: string): AppPlace | null {
  const found = SHEET_PATH.exec(pathname);
  if (!found) return null;
  // What is no range is kept as it is: the page then says so, rather than showing the whole sheet.
  return { app: found[1] ?? "", item: found[2] ?? "", range: (new URLSearchParams(search).get("range") ?? "").toUpperCase().slice(0, 32) };
}

export const isRange = (text: string): boolean => RANGE.test(text);

/**
 * The sheet or board `text` names, when it is exactly one address of `pkg` on
 * one of its `origins`, with that address less anything else it carried.
 * `null` for every other text.
 */
export function parsePlace(text: string, pkg: string, origins: readonly string[]): { place: AppPlace; href: string } | null {
  const raw = text.trim();
  if (raw.length > MAX_ADDRESS || /\s/.test(raw) || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (!origins.includes(url.origin) || url.username || url.password) return null;
  const at = (place: AppPlace, query = "") => ({ place, href: `${url.origin}${url.pathname}${query}` });
  if (pkg === DESIGN_PACKAGE) {
    const board = BOARD_PATH.exec(url.pathname);
    return board && at({ app: board[1] ?? "", item: "", range: "" });
  }
  const place = readSheetPath(url.pathname, url.search);
  if (place) return at(place, place.range && `?range=${isRange(place.range) ? place.range : encodeURIComponent(place.range)}`);
  // The address Hyperfeed's own pages use (`openQuery`); its item is a sheet, or a cell of one.
  const app = url.searchParams.get("open") ?? "";
  const item = url.searchParams.get("item") ?? "";
  const sheet = item.split(":")[0] ?? "";
  return ID.test(app) && (!sheet || ID.test(sheet)) ? at({ app, item: sheet, range: "" }, openQuery({ app, item })) : null;
}
