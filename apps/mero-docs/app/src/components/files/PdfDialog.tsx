// A PDF, page under page. Pages are drawn as they come near, so a long one
// opens at once. Drawn by pdf.js and not by the browser's own viewer: the
// page's security policy lets no frame show a file, and phones have no viewer.

import { useEffect, useRef, useState } from 'react';
import { needsPassword, openPdf, type Pdf } from '@/lib/pdf';
import { ViewerDialog, type ViewerProps } from './ViewerDialog';

const NEAR = '800px'; // how far off screen a page is drawn ahead
const MAX_RATIO = 2; // sharper than this costs memory nobody sees
const A4 = 297 / 210; // a page's shape until it is known

function Page({ pdf, number }: { pdf: Pdf; number: number }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [shape, setShape] = useState(A4);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const seen = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: holder.current?.closest('[data-pdf-pages]'),
      rootMargin: NEAR,
    });
    seen.observe(holder.current!);
    return () => seen.disconnect();
  }, []);

  useEffect(() => {
    const target = canvas.current!;
    if (!near) {
      target.width = 0; // a page far away gives its memory back
      return;
    }
    let live = true;
    let stop = () => {};
    void (async () => {
      const page = await pdf.getPage(number);
      const natural = page.getViewport({ scale: 1 });
      if (!live) return;
      setShape(natural.height / natural.width);
      const width = holder.current!.clientWidth * Math.min(devicePixelRatio || 1, MAX_RATIO);
      const viewport = page.getViewport({ scale: width / natural.width });
      target.width = Math.floor(viewport.width);
      target.height = Math.floor(viewport.height);
      const drawing = page.render({ canvas: target, viewport });
      stop = () => drawing.cancel();
      await drawing.promise;
    })().catch((cause: unknown) => {
      if (!live) return;
      console.warn('[files] pdf page failed', cause);
      setFailed(true);
    });
    return () => {
      live = false;
      stop();
    };
  }, [pdf, number, near]);

  return (
    <div
      ref={holder}
      data-pdf-page={number}
      className="relative mx-auto w-full max-w-4xl bg-white shadow"
      style={{ aspectRatio: `1 / ${shape}` }}
    >
      <canvas ref={canvas} role="img" aria-label={`Page ${number}`} className="h-full w-full" />
      {failed && (
        <p className="absolute inset-0 grid place-content-center text-sm text-neutral-600">
          Page {number} can&apos;t be shown. Download the file to read it.
        </p>
      )}
    </div>
  );
}

export default function PdfDialog({ name, data, onDownload, onClose }: ViewerProps) {
  const [pdf, setPdf] = useState<Pdf | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const opening = openPdf(data);
    opening.pdf.then(
      (opened) => live && setPdf(opened),
      (cause: unknown) => {
        if (!live) return;
        console.warn('[files] pdf failed', cause);
        setError(
          needsPassword(cause)
            ? 'This PDF has a password. Download it to open it in your PDF reader.'
            : "This PDF can't be shown. Download it to open it in your PDF reader.",
        );
      },
    );
    return () => {
      live = false;
      opening.close();
    };
  }, [data]);

  return (
    <ViewerDialog
      name={name}
      about={pdf ? (pdf.numPages === 1 ? '1 page' : `${pdf.numPages} pages`) : undefined}
      onDownload={onDownload}
      onClose={onClose}
    >
      <div data-pdf-pages tabIndex={0} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-muted p-3">
        {error ? (
          <p role="alert" className="py-16 text-center text-sm text-muted-foreground">{error}</p>
        ) : !pdf ? (
          <p role="status" className="py-16 text-center text-sm text-muted-foreground">Opening…</p>
        ) : (
          Array.from({ length: pdf.numPages }, (_, i) => <Page key={i} pdf={pdf} number={i + 1} />)
        )}
      </div>
    </ViewerDialog>
  );
}
