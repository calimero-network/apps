const DEFAULT_MAX_SIDE = 2048; // longest edge kept; matches the iOS apps
const DEFAULT_QUALITY = 0.85; // JPEG quality; matches the iOS apps
const PASS_THROUGH = ["image/gif", "image/svg+xml"]; // animation and vector survive only untouched
const ALPHA_OFFSET = 3; // alpha is the 4th byte of an RGBA pixel

export interface ShrinkOptions {
  maxSide?: number;
  quality?: number;
}

export interface Raster {
  hasAlpha: boolean;
  encode(type: string, quality: number): Promise<Blob | null>;
}

/** Decodes `file` (EXIF orientation applied) and draws it scaled to fit `maxSide`. */
export type Rasterize = (file: Blob, maxSide: number) => Promise<Raster>;

function hasTransparentPixel(rgba: Uint8ClampedArray): boolean {
  for (let i = ALPHA_OFFSET; i < rgba.length; i += 4) if (rgba[i] !== 255) return true;
  return false;
}

export async function browserRasterize(file: Blob, maxSide: number): Promise<Raster> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas =
      typeof OffscreenCanvas === "undefined"
        ? Object.assign(document.createElement("canvas"), { width, height })
        : new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error("no 2d canvas");
    ctx.drawImage(bitmap, 0, 0, width, height);
    return {
      hasAlpha: hasTransparentPixel(ctx.getImageData(0, 0, width, height).data),
      encode: (type, quality) =>
        canvas instanceof HTMLCanvasElement
          ? new Promise((resolve) => canvas.toBlob(resolve, type, quality))
          : canvas.convertToBlob({ type, quality }),
    };
  } finally {
    bitmap.close();
  }
}

/**
 * Downscales and re-encodes a picked image: PNG if it has transparency, else JPEG
 * (canvas WebP encoding is missing in Safari). Returns `file` itself whenever the
 * result would not be smaller or anything fails, so it never blocks an upload.
 */
export async function shrinkImage(
  file: Blob,
  { maxSide = DEFAULT_MAX_SIDE, quality = DEFAULT_QUALITY }: ShrinkOptions = {},
  rasterize: Rasterize = browserRasterize,
): Promise<Blob> {
  if (!file.type.startsWith("image/") || PASS_THROUGH.includes(file.type)) return file;
  try {
    const raster = await rasterize(file, maxSide);
    const type = raster.hasAlpha ? "image/png" : "image/jpeg";
    const out = await raster.encode(type, quality);
    return out && out.type === type && out.size < file.size ? out : file;
  } catch {
    return file;
  }
}
