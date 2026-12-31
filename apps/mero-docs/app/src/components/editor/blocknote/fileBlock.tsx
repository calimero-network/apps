// A file in a document that is not a picture: its name, what it is and how
// large. A PDF opens in the page; every file can be downloaded. Its bytes are
// only ever handed to the browser as a download or to the PDF reader, so a file
// a member added never runs as part of the app.

import { lazy, Suspense, useContext, useRef, useState } from 'react';
import { createBlockConfig } from '@blocknote/core';
import { createReactBlockSpec, type ReactCustomBlockRenderProps } from '@blocknote/react';
import { Download, Eye, File, FileText, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useMero } from '@/calimero/react';
import { classifyError } from '@/calimero/errors';
import { fileKind, fileSize, isPdf, isPdfName } from '@/lib/files';
import { parseBlobRef } from '@/lib/images';
import { FilesContext } from './filesContext';

const PdfDialog = lazy(() => import('./PdfDialog'));

const FAILED = "Couldn't get the file. Check your connection and try again.";
const DENIED = "Files can't be opened in this session.";
const NOT_A_PDF = "This file isn't a PDF, so it can only be downloaded.";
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

function save(bytes: ArrayBuffer, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name || 'file';
  a.click();
  // The browser has the bytes once the click is handled; a later task is late enough.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function FileCard({ block }: Props) {
  const { name, url, caption, size } = block.props;
  const contextId = useContext(FilesContext);
  const { admin } = useMero();
  const bytes = useRef<{ id: string; data: ArrayBuffer } | null>(null);
  const [busy, setBusy] = useState<'open' | 'download' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<ArrayBuffer | null>(null);
  const blobId = parseBlobRef(url);
  const ready = !!blobId && !!admin && !!contextId;

  const run = async (what: 'open' | 'download') => {
    if (!blobId || !admin || !contextId) return;
    setBusy(what);
    setError(null);
    try {
      if (bytes.current?.id !== blobId) {
        bytes.current = { id: blobId, data: await admin.getBlob(blobId, { contextId }) };
      }
      const { data } = bytes.current;
      if (what === 'download') save(data, name);
      else if (isPdf(new Uint8Array(data))) setPdf(data);
      else setError(NOT_A_PDF);
    } catch (cause) {
      console.warn('[files] read failed', cause);
      setError(classifyError(cause).kind === 'forbidden' ? DENIED : FAILED);
    } finally {
      setBusy(null);
    }
  };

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
        {isPdfName(name) && (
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
      {pdf && (
        <Suspense fallback={null}>
          <PdfDialog
            name={label}
            data={pdf}
            onDownload={() => save(pdf, name)}
            onClose={() => setPdf(null)}
          />
        </Suspense>
      )}
    </div>
  );
}

// No `parse` rule: pasted HTML never becomes a file block, except one copied from a document here.
export const fileBlock = createReactBlockSpec(createFileBlockConfig, {
  render: FileCard,
  // A blob reference means nothing outside this app, so a copy carries the words.
  toExternalHTML: ({ block }) => <p>{block.props.caption || block.props.name}</p>,
})();
