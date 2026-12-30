// Opening and downloading one stored file: a file block's, or a folder's own.
// Its bytes are read once, checked for what they are, and shown over the page.

import { lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import { useMero } from '@/calimero/react';
import { classifyError } from '@/calimero/errors';
import { isPdf, isPdfName, saveFile } from '@/lib/files';
import { sniffImageType } from '@/lib/images';
import { PictureDialog } from './PictureDialog';

const PdfDialog = lazy(() => import('./PdfDialog'));

const FAILED = "Couldn't get the file. Check your connection and try again.";
const DENIED = "Files can't be opened in this session.";
const notA = (what: string) => `This file isn't a ${what}, so it can only be downloaded.`;

interface Input {
  blobId: string | null;
  name: string;
  contextId: string | null;
}

export interface StoredFile {
  /** Whether it can be read yet. */
  ready: boolean;
  busy: 'open' | 'download' | null;
  error: string | null;
  run: (what: 'open' | 'download') => Promise<void>;
  /** The open file, to render; nothing while it is closed. */
  viewer: ReactNode;
}

export function useStoredFile({ blobId, name, contextId }: Input): StoredFile {
  const { admin } = useMero();
  const bytes = useRef<{ id: string; data: ArrayBuffer } | null>(null);
  const [busy, setBusy] = useState<'open' | 'download' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ data: ArrayBuffer; as: 'pdf' | 'picture' } | null>(null);

  const run = async (what: 'open' | 'download') => {
    if (!blobId || !admin || !contextId) return;
    setBusy(what);
    setError(null);
    try {
      if (bytes.current?.id !== blobId) {
        bytes.current = { id: blobId, data: await admin.getBlob(blobId, { contextId }) };
      }
      const { data } = bytes.current;
      const head = new Uint8Array(data);
      const pdf = isPdfName(name);
      if (what === 'download') saveFile(data, name);
      else if (pdf ? isPdf(head) : sniffImageType(head)) setOpen({ data, as: pdf ? 'pdf' : 'picture' });
      else setError(notA(pdf ? 'PDF' : 'picture'));
    } catch (cause) {
      console.warn('[files] read failed', cause);
      setError(classifyError(cause).kind === 'forbidden' ? DENIED : FAILED);
    } finally {
      setBusy(null);
    }
  };

  const shown = open && {
    name: name || 'File',
    data: open.data,
    onDownload: () => saveFile(open.data, name),
    onClose: () => setOpen(null),
  };
  const viewer =
    shown &&
    (open.as === 'picture' ? (
      <PictureDialog {...shown} />
    ) : (
      <Suspense fallback={null}>
        <PdfDialog {...shown} />
      </Suspense>
    ));
  return { ready: !!blobId && !!admin && !!contextId, busy, error, run, viewer };
}
