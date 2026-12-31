import { createContext } from 'react';
import type { EmbedPages } from '@/hooks/useEmbedPages';
import type { ShowPlace } from '@/hooks/useShowPlace';

/** The docs context an open document's pictures and files are read through. */
export const FilesContext = createContext<string | null>(null);

/** Where a document's embeds are opened; without a page, an embed has no way there. */
export const EmbedPagesContext = createContext<EmbedPages>({});

/** What shows a sheet or a board from its address here; undefined for who can't edit. */
export const ShowPlaceContext = createContext<ShowPlace | undefined>(undefined);
