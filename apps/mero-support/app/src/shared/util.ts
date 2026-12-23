// Pure helpers the widget and the console share: encodings the node's routes take, and how the
// widget cuts a message's files. Type-checked (`tsc -b`) and unit-tested (util.test.ts).

/** Bytes as lowercase hex. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Lowercase or uppercase hex as bytes (an odd trailing digit is dropped). */
export function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
}

/** Base64 (standard, padded) as bytes. */
export function b64ToBytes(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

/** Bytes as base64 (standard, padded), in chunks so a large file does not overflow the stack. */
export function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A Blob's bytes as base64. */
export async function fileToB64(file: Blob): Promise<string> {
  return bytesToB64(new Uint8Array(await file.arrayBuffer()));
}

/** UTF-8 text as base64url without padding: the node's `x-calimero-args` header. */
export function b64url(text: string): string {
  return bytesToB64(new TextEncoder().encode(text)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A presence state as the node's route takes it: JSON as hex, or null (leave). */
export function presenceHex(value: unknown): string | null {
  return value == null ? null : toHex(new TextEncoder().encode(JSON.stringify(value)));
}

/** A presence entry's state back as JSON; null when absent or not JSON. */
export function presenceValue(hex: string | null | undefined): unknown {
  if (!hex) return null;
  try {
    return JSON.parse(new TextDecoder().decode(fromHex(hex)));
  } catch {
    return null;
  }
}

/** What the desk takes from a visitor, per message: `MAX_INLINE_BYTES`, `MAX_VISITOR_FILE`, `MAX_FILES`. */
export const MAX_INLINE = 256 * 1024;
export const MAX_FILE = 10 * 1024 * 1024;
export const MAX_FILES = 5;
/** A file this small goes inline, while the message's inline total still fits. */
export const INLINE_ONE = 192 * 1024;

/**
 * How the widget sends a message's files: small ones inline in the call, larger ones (up to
 * `MAX_FILE`) in pieces. Answers the indexes of each, or throws the reason the message is refused.
 */
export function planFiles(sizes: readonly number[]): { inline: number[]; pieces: number[] } {
  if (sizes.length > MAX_FILES) throw new Error(`At most ${MAX_FILES} files a message.`);
  const tooBig = sizes.findIndex((n) => n > MAX_FILE);
  if (tooBig >= 0) throw new Error(`File ${tooBig + 1} is over ${MAX_FILE >> 20} MB.`);
  const inline: number[] = [];
  const pieces: number[] = [];
  let total = 0;
  sizes.forEach((n, i) => {
    if (n <= INLINE_ONE && total + n <= MAX_INLINE) {
      total += n;
      inline.push(i);
    } else {
      pieces.push(i);
    }
  });
  return { inline, pieces };
}

/** A byte count for people: 512 B, 3 KB, 1.4 MB. */
export function size(n: number): string {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
}
