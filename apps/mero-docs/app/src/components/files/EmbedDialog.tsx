// The sheet or board a folder's link shows, live, as large as the window lets it be.

import { EmbedView } from '@/components/embeds/EmbedView';
import { EmbedPagesContext, FilesContext } from '@/components/editor/blocknote/filesContext';
import { useEmbedPages } from '@/hooks/useEmbedPages';
import { ViewerDialog } from './ViewerDialog';

interface Props {
  id: string;
  name: string;
  link: string;
  contextId: string | null;
  onClose: () => void;
}

export default function EmbedDialog({ id, name, link, contextId, onClose }: Props) {
  const pages = useEmbedPages();
  return (
    <ViewerDialog name={name} onClose={onClose}>
      <div className="min-h-0 flex-1 overflow-auto bg-muted p-3">
        <FilesContext.Provider value={contextId}>
          <EmbedPagesContext.Provider value={pages}>
            <EmbedView id={id} link={link} tall />
          </EmbedPagesContext.Provider>
        </FilesContext.Provider>
      </div>
    </ViewerDialog>
  );
}
