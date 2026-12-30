// The one pdf.js import. The legacy build and its own worker, as Sign uses: the
// default build needs engine features Safari and older webviews lack. The
// worker is an asset of this app, since the page may load scripts from nowhere else.

import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerSrc from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

export type Pdf = pdfjs.PDFDocumentProxy;

/** Opens a PDF; pdf.js takes the buffer it is given, so it gets a copy. */
export function openPdf(data: ArrayBuffer): { pdf: Promise<Pdf>; close: () => void } {
  const task = pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) });
  return { pdf: task.promise, close: () => void task.destroy() };
}

/** Whether opening failed because the PDF asks for a password. */
export const needsPassword = (cause: unknown) => (cause as Error)?.name === 'PasswordException';
