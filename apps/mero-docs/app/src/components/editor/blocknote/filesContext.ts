import { createContext } from 'react';

/** The docs context an open document's pictures and files are read through. */
export const FilesContext = createContext<string | null>(null);
