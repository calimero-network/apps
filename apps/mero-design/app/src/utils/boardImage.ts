import { shrinkImage } from "@calimero-apps/image-shrink";

const KEEP_ORIGINAL_KEY = "mero-design:keep-original-images";
const BOARD_IMAGE_MAX_SIDE = 1600; // an image shows at most 400 px wide; 4x leaves room to zoom

export function getKeepOriginal(): boolean {
  try {
    return localStorage.getItem(KEEP_ORIGINAL_KEY) === "1";
  } catch {
    return false;
  }
}

export function setKeepOriginal(keep: boolean): void {
  try {
    localStorage.setItem(KEEP_ORIGINAL_KEY, keep ? "1" : "0");
  } catch {
    // storage blocked: the choice lasts only until reload
  }
}

/** The bytes a board stores for a picked image: shrunk unless the person keeps originals. */
export function boardImageBytes(file: File): Promise<Blob> {
  return getKeepOriginal() ? Promise.resolve(file) : shrinkImage(file, { maxSide: BOARD_IMAGE_MAX_SIDE });
}
