/**
 * A card's monogram: up to two initials. Purely presentational.
 */
export function initials(name: string): string {
  const words = name
    .trim()
    .split(/[\s\-_.—]+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (words.length === 0) return '·';
  const first = [...words[0]][0] ?? '';
  const second = words.length > 1 ? ([...words[1]][0] ?? '') : '';
  return (first + second).toUpperCase();
}
