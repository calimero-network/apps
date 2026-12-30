/** The largest picture a document takes (Hyperfeed Docs' `receiveEmbed`). */
export const MAX_EMBED_BYTES = 256 * 1024;
const LARGEST_SIDE = 1600;
const SMALLEST_SIDE = 200;

const byteLength = (base64: string) => (base64.length * 3) / 4;

/**
 * The board as a base64 PNG small enough for a document: `render` draws it with
 * its longest side at most that many pixels, and is asked for a smaller one
 * until it fits.
 */
export function embedPicture(render: (longestSide: number) => string): string {
  for (let side = LARGEST_SIDE; side >= SMALLEST_SIDE; side = Math.floor(side * 0.75)) {
    const picture = render(side).split(",")[1] ?? "";
    if (picture && byteLength(picture) <= MAX_EMBED_BYTES) return picture;
  }
  throw new Error("This board is too detailed to show in a document.");
}
