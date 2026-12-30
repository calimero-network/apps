// What a document shows of another app: a range of a spreadsheet, or a board.
// The other app sends it into the folder's docs instance, so whoever can open
// the document sees it, with or without access to where it came from.

import {
  DESIGN_PACKAGE,
  SHEETS_PACKAGE,
  appOrigins,
  devOrigins,
  parseShownLink,
  placeUrl,
  withoutTicket,
  type DevOrigins,
  type ShownLink,
  type Target,
} from '@calimero-apps/connect';

export const EMBED_KINDS = ['sheet', 'design'] as const;
export type EmbedKind = (typeof EMBED_KINDS)[number];

export const EMBED_PACKAGES: Record<EmbedKind, string> = { sheet: SHEETS_PACKAGE, design: DESIGN_PACKAGE };
export const EMBED_APPS: Record<EmbedKind, string> = { sheet: 'Hyperfeed Sheets', design: 'Hyperfeed Design' };

const EMBED_ID = /^embed-[0-9a-f]{48}$/; // what `newEmbed` answers
export const isEmbedId = (id: string) => EMBED_ID.test(id);

/** Where a development page finds the other apps. */
export const devPages = (): DevOrigins => devOrigins(import.meta.env.VITE_CALIMERO_APP_ORIGINS);

/** The address of what an embed shows, on the other app's `page`. */
export function embedSource(page: string, { kind, source, item }: { kind: string; source: string | null; item: string }): string {
  if (!source) return page;
  return placeUrl(page, kind === 'design' ? DESIGN_PACKAGE : SHEETS_PACKAGE, { app: source, item });
}

/** What a link copied in one of the apps shows, when `text` is exactly one, from this cluster. */
export function readShownLink(text: string, target: Target | null): { kind: EmbedKind; link: ShownLink } | null {
  for (const kind of EMBED_KINDS) {
    const pkg = EMBED_PACKAGES[kind];
    const link = parseShownLink(text, pkg, appOrigins(pkg, window.location.href, target, devPages()));
    if (link) return { kind, link };
  }
  return null;
}

const MAX_LINK = 2048; // the contract's MAX_URL_LEN

/** The address of a copied link, without what lets a document show it. */
export const plainLink = withoutTicket;

/** What someone typed or pasted as a web address, `https://` added where they left it out; null when it is none. */
export function typedLink(text: string): string | null {
  const typed = text.trim();
  const full = /^https?:\/\//i.test(typed) ? typed : /^[\w-]+(\.[\w-]+)+([:/?#]|$)/.test(typed) ? `https://${typed}` : '';
  const link = /\s/.test(full) ? null : webLink(full);
  if (!link) return null;
  const url = new URL(link);
  return url.username || url.password || url.href.length > MAX_LINK ? null : url.href;
}

/** `text` when it is a web address, else null: what a block or a row may link to. */
export function webLink(text: string): string | null {
  return URL.canParse(text) && ['http:', 'https:'].includes(new URL(text).protocol) ? text : null;
}
