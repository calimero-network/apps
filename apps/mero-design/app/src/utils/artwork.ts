/**
 * Generated colours and letters for teams and projects (components/Artwork,
 * the Teams page's team tiles). Pure functions of an id, so a team or project
 * keeps its look on every device.
 */

/** The two tones a generated tile is drawn in: Hyperfeed's tints. */
const TILE_PALETTES: [string, string][] = [
  ["#e3e9ff", "#3e63f5"],
  ["#cdd8ff", "#3451d1"],
  ["#eceef5", "#6f7589"],
  ["#dfe2ec", "#3c4256"],
  ["#ddd4ff", "#1d4fa8"],
];

/** A stable small number for a string, so a team or project keeps its colours. */
export function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function paletteFor(id: string): [string, string] {
  return TILE_PALETTES[seedOf(id) % TILE_PALETTES.length];
}

/** Up to two letters for a name: "Brand refresh" → "BR", "acme" → "AC". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/[\s_\-./]+/).filter(Boolean);
  if (words.length === 0) return "?";
  const letters =
    words.length === 1
      ? Array.from(words[0]).slice(0, 2).join("")
      : Array.from(words[0])[0] + Array.from(words[1])[0];
  return letters.toUpperCase();
}

/** The flat colour behind `id`'s tile, as a CSS background. */
export function tileColour(id: string): string {
  return paletteFor(id)[0];
}
