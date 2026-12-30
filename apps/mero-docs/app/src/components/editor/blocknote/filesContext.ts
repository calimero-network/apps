import { createContext } from 'react';
import type { EmbedPages } from '@/hooks/useEmbedPages';

/** The docs context an open document's pictures and files are read through. */
export const FilesContext = createContext<string | null>(null);

/** Where a document's embeds are opened; without a page, an embed has no way there. */
export const EmbedPagesContext = createContext<EmbedPages>({});
