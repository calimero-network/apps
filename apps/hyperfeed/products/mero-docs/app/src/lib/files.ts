// Files of a folder and its documents: how large, what they are called, and
// which of them open in the page.

export const MAX_FILE_BYTES = 16 * 1024 * 1024; // the most one upload carries (the contract's MAX_FILE_BYTES)
const PDF_HEADER_WITHIN = 1024; // a PDF may start with other bytes, but names itself this early
const KB = 1024;

const KINDS: Record<string, string> = {
  pdf: 'PDF',
  doc: 'Word document',
  docx: 'Word document',
  xls: 'Spreadsheet',
  xlsx: 'Spreadsheet',
  ods: 'Spreadsheet',
  csv: 'CSV table',
  ppt: 'Presentation',
  pptx: 'Presentation',
  key: 'Presentation',
  txt: 'Text',
  md: 'Text',
  zip: 'ZIP archive',
  mp4: 'Video',
  mov: 'Video',
  webm: 'Video',
  mp3: 'Audio',
  m4a: 'Audio',
  wav: 'Audio',
};

function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** What to call a file, from its name alone: "PDF", "Word document", else its extension. */
export function fileKind(name: string): string {
  const ext = extension(name);
  return KINDS[ext] ?? (/^[a-z0-9]{1,5}$/.test(ext) ? `${ext.toUpperCase()} file` : 'File');
}

export const isPdfName = (name: string) => extension(name) === 'pdf';

/** Whether the page can show the file, going by its name: a PDF or a picture. */
export const opensInPage = (name: string) =>
  ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp'].includes(extension(name));

/** Whether the bytes are a PDF, whatever the file is called. */
export function isPdf(bytes: Uint8Array): boolean {
  return new TextDecoder('latin1').decode(bytes.subarray(0, PDF_HEADER_WITHIN)).includes('%PDF-');
}

/** "3 KB", "2.4 MB"; empty for a size nobody recorded. */
export function fileSize(bytes: number): string {
  if (!(bytes > 0)) return '';
  if (bytes < KB) return `${bytes} B`;
  if (bytes < KB * KB) return `${Math.round(bytes / KB)} KB`;
  return `${(bytes / (KB * KB)).toFixed(1)} MB`;
}

/** Hands the bytes to the browser as a download, never as something it would run. */
export function saveFile(bytes: ArrayBuffer, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name || 'file';
  a.click();
  // The browser has the bytes once the click is handled; a later task is late enough.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
