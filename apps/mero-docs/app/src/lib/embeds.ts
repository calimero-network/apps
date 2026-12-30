// What a document shows of another app: a range of a spreadsheet, or a board.
// The other app sends it into the folder's docs instance, so whoever can open
// the document sees it, with or without access to where it came from.

import { DESIGN_PACKAGE, SHEETS_PACKAGE, devOrigins, openQuery, type DevOrigins } from '@calimero-apps/connect';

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
  return page + (kind === 'design' ? `boards/${encodeURIComponent(source)}` : openQuery({ app: source, item }));
}
