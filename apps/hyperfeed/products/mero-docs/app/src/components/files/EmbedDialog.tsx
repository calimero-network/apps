// The sheet or board a folder's link shows, live, as large as the window lets it be.

import { EmbedView } from '@/components/embeds/EmbedView';
import { EmbedPagesContext, FilesContext, ShowPlaceContext } from '@/components/editor/blocknote/filesContext';
import { useEmbedPages } from '@/hooks/useEmbedPages';
import type { ShowPlace } from '@/hooks/useShowPlace';
import { ViewerDialog } from './ViewerDialog';

interface Props {
  id: string;
  name: string;
  link: string;
  contextId: string | null;
  /** For who can edit the folder. */
  places?: ShowPlace;
  onClose: () => void;
}

export default function EmbedDialog({ id, name, link, contextId, places, onClose }: Props) {
  const pages = useEmbedPages();
  return (
    <ViewerDialog name={name} onClose={onClose}>
      <div className="min-h-0 flex-1 overflow-auto bg-muted p-3">
        <FilesContext.Provider value={contextId}>
          <EmbedPagesContext.Provider value={pages}>
            <ShowPlaceContext.Provider value={places}>
              <EmbedView id={id} link={link} tall />
            </ShowPlaceContext.Provider>
          </EmbedPagesContext.Provider>
        </FilesContext.Provider>
      </div>
    </ViewerDialog>
  );
}
