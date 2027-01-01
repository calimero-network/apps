/**
 * What a signed document looks like: the file everyone signed, with each
 * signer's marks drawn on it, and a last page saying who signed and when.
 *
 * The agreement keeps the file as it was uploaded and every signature's marks
 * beside it (`getDocumentSignatures`). Nothing made here is stored: it is drawn
 * again from those each time it is shown or downloaded.
 */
import {
  BlendMode,
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib';

import type { DocumentSignature, Mark, SignerChange } from './meroSign';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A signature somebody put on the page, in the units of a page rendered at `scale`. */
export interface Placed extends Box {
  pageNumber: number;
}

/**
 * Where a placed image is, in PDF points from the top left of the page as it
 * is shown: what the agreement records. The image keeps its shape inside the
 * box it was placed in, as the page shows it while it is being placed.
 */
export function markBox(
  placed: Placed,
  scale: number,
  image: { width: number; height: number },
): Box {
  const fit = Math.min(
    placed.width / image.width,
    placed.height / image.height,
  );
  const width = image.width * fit;
  const height = image.height * fit;
  return {
    x: (placed.x + (placed.width - width) / 2) / scale,
    y: (placed.y + (placed.height - height) / 2) / scale,
    width: width / scale,
    height: height / scale,
  };
}

/**
 * The same box in the page's own space (from the bottom left, before the page
 * is turned by `rotation`), as `drawImage` takes it: where the image's corner
 * goes and how far it is turned so that it reads upright.
 */
export function inPageSpace(
  mark: Box,
  crop: Box,
  rotation: number,
): Box & { angle: number } {
  const angle = (((Math.round(rotation / 90) * 90) % 360) + 360) % 360;
  const { x, y, width, height } = mark;
  const right = crop.x + crop.width;
  const top = crop.y + crop.height;
  const corner = {
    0: { x: crop.x + x, y: top - y - height },
    90: { x: crop.x + y + height, y: crop.y + x },
    180: { x: right - x, y: crop.y + y + height },
    270: { x: right - y - height, y: top - x },
  }[angle as 0 | 90 | 180 | 270];
  return { ...corner, width, height, angle };
}

/** The part of a page a reader shows: its crop box, within its media box. */
function shownBox(page: PDFPage): Box {
  const crop = page.getCropBox();
  const media = page.getMediaBox();
  const x = Math.max(crop.x, media.x);
  const y = Math.max(crop.y, media.y);
  const width = Math.min(crop.x + crop.width, media.x + media.width) - x;
  const height = Math.min(crop.y + crop.height, media.y + media.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : media;
}

export interface SignedCopy {
  bytes: Uint8Array<ArrayBuffer>;
  /** The signers with a mark that could not be drawn. */
  incomplete: string[];
}

export interface RecordDetails {
  name: string;
  hash: string;
  requiredSigners: string[];
  changes: SignerChange[];
  nameOf: (account: string) => string | undefined;
}

/**
 * `original` with the marks of `signatures` drawn on it, and the record page
 * when `record` is given. `images` holds the marks' images by id.
 */
export async function signedCopy(
  original: ArrayBuffer,
  signatures: DocumentSignature[],
  images: Map<string, Uint8Array>,
  record?: RecordDetails,
): Promise<SignedCopy> {
  const pdf = await PDFDocument.load(original);
  const pages = pdf.getPages();
  const embedded = new Map<string, Promise<PDFImage>>();
  const incomplete = new Set<string>();
  const draw = async (mark: Mark) => {
    const page = pages[mark.page - 1];
    const bytes = images.get(mark.image);
    if (!page || !bytes) throw new Error('no such page, or no image');
    if (!embedded.has(mark.image))
      embedded.set(mark.image, pdf.embedPng(bytes));
    const image = await embedded.get(mark.image)!;
    const { angle, ...box } = inPageSpace(
      mark,
      shownBox(page),
      page.getRotation().angle,
    );
    // Multiplied, as ink on paper: a drawn signature's white background never
    // hides the text under it.
    page.drawImage(image, {
      ...box,
      rotate: degrees(angle),
      blendMode: BlendMode.Multiply,
    });
  };
  for (const signature of signatures) {
    for (const mark of signature.marks) {
      await draw(mark).catch(() => incomplete.add(signature.signer));
    }
  }
  if (record) await addRecord(pdf, signatures, record);
  return {
    bytes: new Uint8Array(await pdf.save()),
    incomplete: [...incomplete],
  };
}

const time = (ms: number) =>
  `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`;

/** The last page: what was signed, by whom and when. */
async function addRecord(
  pdf: PDFDocument,
  signatures: DocumentSignature[],
  record: RecordDetails,
): Promise<void> {
  const [plain, bold] = [
    await pdf.embedFont(StandardFonts.Helvetica),
    await pdf.embedFont(StandardFonts.HelveticaBold),
  ];
  const known = new Set(plain.getCharacterSet());
  const [width, height, margin] = [595, 842, 56];
  let page = pdf.addPage([width, height]);
  let y = height - margin;
  const write = (
    text: string,
    {
      size = 10,
      font = plain,
      gap = 4,
    }: { size?: number; font?: PDFFont; gap?: number } = {},
  ) => {
    for (const line of wrap(
      printable(text, known),
      font,
      size,
      width - 2 * margin,
    )) {
      if (y - size < margin) {
        page = pdf.addPage([width, height]);
        y = height - margin;
      }
      y -= size;
      page.drawText(line, {
        x: margin,
        y,
        size,
        font,
        color: rgb(0.1, 0.1, 0.12),
      });
      y -= gap;
    }
  };
  const person = (account: string) => {
    const name = record.nameOf(account);
    return name ? `${name} (${account})` : account;
  };
  const signed = new Set(signatures.map((s) => s.signer));
  const waiting = record.requiredSigners.filter((who) => !signed.has(who));

  write('Signature record', { size: 18, font: bold, gap: 10 });
  write(record.name, { size: 12, font: bold });
  write(`SHA-256 of the document: ${record.hash}`, { gap: 10 });
  write(
    'Everyone below signed the document as it was uploaded, which has this SHA-256. This copy shows it with their ' +
      'signatures drawn on the pages, and this record added; to compare the SHA-256, download the original.',
    { gap: 4 },
  );
  y -= 8;
  write(
    `Signed by ${record.requiredSigners.length - waiting.length} of ${record.requiredSigners.length}`,
    { size: 12, font: bold, gap: 8 },
  );
  for (const s of signatures) {
    write(person(s.signer), { font: bold });
    write(`Agreed to sign electronically ${time(s.consented_at)}`);
    write(
      `Signed ${time(s.signed_at)}${record.requiredSigners.includes(s.signer) ? '' : ' (not one of the required signers)'}`,
      { gap: 10 },
    );
  }
  if (waiting.length > 0) {
    write('Not signed yet', { size: 12, font: bold, gap: 8 });
    for (const who of waiting) write(person(who));
    y -= 8;
  }
  if (record.changes.length > 0) {
    write('Changes to who signs', { size: 12, font: bold, gap: 8 });
    for (const c of record.changes) {
      write(
        `${time(c.changed_at)}: ${person(c.changed_by)} ${c.added ? 'added' : 'removed'} ${person(c.user_id)}`,
      );
    }
  }
}

/** `text` in the characters the record's font has, the others as "?". */
function printable(text: string, known: Set<number>): string {
  return [...text.normalize('NFC')]
    .map((c) => (known.has(c.codePointAt(0)!) ? c : /\s/.test(c) ? ' ' : '?'))
    .join('');
}

/** `text` in lines at most `room` wide; a word longer than a line is broken. */
function wrap(
  text: string,
  font: PDFFont,
  size: number,
  room: number,
): string[] {
  const fits = (line: string) => font.widthOfTextAtSize(line, size) <= room;
  const lines: string[] = [];
  let line = '';
  for (let word of text.split(' ')) {
    if (line && fits(`${line} ${word}`)) {
      line += ` ${word}`;
      continue;
    }
    if (line) lines.push(line);
    while (!fits(word)) {
      let end = word.length;
      while (end > 1 && !fits(word.slice(0, end))) end -= 1;
      lines.push(word.slice(0, end));
      word = word.slice(end);
    }
    line = word;
  }
  return [...lines, line];
}
