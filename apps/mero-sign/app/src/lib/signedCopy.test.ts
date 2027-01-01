import { PDFDocument, PDFName, degrees } from 'pdf-lib';
import { describe, expect, it } from 'vitest';

import type { DocumentSignature, Mark } from './meroSign';
import { inPageSpace, markBox, signedCopy } from './signedCopy';
import { dataURLToBlob } from './utils';

/** A 1x1 PNG. */
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const png = async () => new Uint8Array(await dataURLToBlob(PNG).arrayBuffer());

const paper = async (rotation = 0) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]).setRotation(degrees(rotation));
  return new Uint8Array(await pdf.save()).buffer;
};
const mark = (over: Partial<Mark> = {}): Mark => ({
  image: 'img',
  page: 1,
  x: 100,
  y: 50,
  width: 90,
  height: 30,
  ...over,
});
const signature = (signer: string, marks: Mark[]): DocumentSignature => ({
  signer,
  hash: 'h',
  consented_at: 1_700_000_000_000,
  signed_at: 1_700_000_060_000,
  marks,
});

describe('where a mark goes', () => {
  it('keeps the image’s shape, centered in the box it was placed in, in page points', () => {
    const placed = { pageNumber: 1, x: 150, y: 75, width: 150, height: 75 };
    expect(markBox(placed, 1.5, { width: 400, height: 100 })).toEqual({
      x: 100,
      y: 62.5,
      width: 100,
      height: 25,
    });
  });

  // The image's corners, turned as it is drawn, against where the reader put it.
  it.each([0, 90, 180, 270])(
    'is the same place on a page turned by %i degrees',
    (rotation) => {
      const crop = { x: 10, y: 20, width: 600, height: 800 };
      const m = mark();
      const drawn = inPageSpace(m, crop, rotation);
      const [cos, sin] = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] }[
        rotation
      ]!;
      /** A point of the page as a reader of the turned page sees it, from the top left. */
      const shown = (px: number, py: number) => {
        const [x, y] = [px - crop.x, py - crop.y];
        return {
          0: [x, 800 - y],
          90: [y, x],
          180: [600 - x, y],
          270: [800 - y, 600 - x],
        }[rotation]!;
      };
      const corner = (u: number, v: number) =>
        shown(
          drawn.x + u * m.width * cos - v * m.height * sin,
          drawn.y + u * m.width * sin + v * m.height * cos,
        );
      expect(corner(0, 1)).toEqual([m.x, m.y]); // top left
      expect(corner(1, 0)).toEqual([m.x + m.width, m.y + m.height]); // bottom right
    },
  );
});

describe('the signed copy', () => {
  const images = async () => new Map([['img', await png()]]);

  it('draws every signature on its page and leaves the original as it is', async () => {
    const original = await paper();
    const before = new Uint8Array(original.slice(0));
    const copy = await signedCopy(
      original,
      [signature('ann', [mark()]), signature('bob', [mark({ y: 400 })])],
      await images(),
    );
    expect(copy.incomplete).toEqual([]);
    expect(new Uint8Array(original)).toEqual(before);
    const page = (await PDFDocument.load(copy.bytes)).getPage(0);
    expect(
      page.node
        .Resources()!
        .lookup(PDFName.of('XObject'))!
        .toString()
        .match(/Image/g),
    ).toHaveLength(2);
  });

  it('names whoever’s mark cannot be drawn instead of leaving it out silently', async () => {
    const copy = await signedCopy(
      await paper(),
      [
        signature('ann', [mark({ page: 9 })]),
        signature('bob', [mark({ image: 'lost' })]),
        signature('cy', [mark()]),
      ],
      await images(),
    );
    expect(copy.incomplete).toEqual(['ann', 'bob']);
  });

  it('ends with a record of who signed, whatever their names are written in', async () => {
    const copy = await signedCopy(
      await paper(),
      [signature('ann', [mark()])],
      await images(),
      {
        name: '契約.pdf',
        hash: 'ab'.repeat(32),
        requiredSigners: ['ann', 'bob'],
        changes: [
          {
            user_id: 'cy',
            added: false,
            changed_by: 'ann',
            changed_at: 1_700_000_000_000,
          },
        ],
        nameOf: (id) => (id === 'ann' ? 'Ань Ann' : undefined),
      },
    );
    expect((await PDFDocument.load(copy.bytes)).getPageCount()).toBe(2);
  });
});
