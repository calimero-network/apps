// A file in a document that is not a picture: its name, what it is and how
// large. A PDF or a picture opens in the page; every file can be downloaded. Its bytes are
// only ever handed to the browser as a download, to the PDF reader or as a
// picture, so a file
// a member added never runs as part of the app.

import { useContext } from 'react';
import { createBlockConfig } from '@blocknote/core';
import { createReactBlockSpec, type ReactCustomBlockRenderProps } from '@blocknote/react';
import { Download, Eye, File, FileText, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useStoredFile } from '@/components/files/useStoredFile';
import { fileKind, fileSize, isPdfName, opensInPage } from '@/lib/files';
import { parseBlobRef } from '@/lib/images';
import { FilesContext } from './filesContext';

const BROKEN = "This file can't be opened.";

const createFileBlockConfig = createBlockConfig(
  () =>
    ({
      type: 'file',
      propSchema: {
        name: { default: '' },
        url: { default: '' },
        caption: { default: '' },
        size: { default: 0 },
      },
      content: 'none',
    }) as const,
);

type Props = ReactCustomBlockRenderProps<typeof createFileBlockConfig>;

function FileCard({ block }: Props) {
  const { name, url, caption, size } = block.props;
  const contextId = useContext(FilesContext);
  const blobId = parseBlobRef(url);
  const { ready, busy, error, run, viewer } = useStoredFile({ blobId, name, contextId });

  const Icon = isPdfName(name) ? FileText : File;
  const about = [fileKind(name), fileSize(size)].filter(Boolean).join(' · ');
  const label = name || 'File';
  return (
    <div contentEditable={false} className="w-full max-w-xl" data-file-block={blobId ? 'ready' : 'broken'}>
      <div className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-card-foreground">
        <Icon aria-hidden className="h-6 w-6 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={label}>
            {label}
          </p>
          <p className="truncate text-xs text-muted-foreground">{about}</p>
        </div>
        {opensInPage(name) && (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Open ${label}`}
            disabled={!ready || busy !== null}
            onClick={() => void run('open')}
          >
            {busy === 'open' ? <Loader2 aria-hidden className="animate-spin" /> : <Eye aria-hidden />}
            Open
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="px-2"
          aria-label={`Download ${label}`}
          title="Download"
          disabled={!ready || busy !== null}
          onClick={() => void run('download')}
        >
          {busy === 'download' ? <Loader2 aria-hidden className="animate-spin" /> : <Download aria-hidden />}
        </Button>
      </div>
      {(error || !blobId) && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error ?? BROKEN}
        </p>
      )}
      {caption && <p className="mt-1 text-sm text-muted-foreground">{caption}</p>}
      {viewer}
    </div>
  );
}

// No `parse` rule: pasted HTML never becomes a file block, except one copied from a document here.
export const fileBlock = createReactBlockSpec(createFileBlockConfig, {
  render: FileCard,
  // A blob reference means nothing outside this app, so a copy carries the words.
  toExternalHTML: ({ block }) => <p>{block.props.caption || block.props.name}</p>,
})();
