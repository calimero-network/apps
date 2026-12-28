/** A 64-hex account id, shortened for a byline: `a1b2c3…7890`. */
export function shortAccount(account: string): string {
  return account.length > 12 ? `${account.slice(0, 6)}…${account.slice(-4)}` : account;
}

/**
 * What to call someone. The name given here if any, else
 * the name they set for the whole namespace (`spaceName`, shared by every app
 * on it), else a short id — never a blank byline, because posting before
 * naming yourself is normal.
 */
export function displayName(
  account: string,
  name: string | null | undefined,
  spaceName?: string | null,
): string {
  return name?.trim() || spaceName?.trim() || shortAccount(account);
}

/** Up to two letters for an avatar: "Ana Lee" -> "AL", unnamed -> from the id. */
export function initials(
  account: string,
  name: string | null | undefined,
  spaceName?: string | null,
): string {
  const words = (name?.trim() || spaceName || "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return account.slice(0, 2).toUpperCase();
}

/** Hyperfeed's tints, light enough for ink letters. */
const TILES = ["#cdd8ff", "#dfe2ec", "#ddd4ff", "#e3e9ff", "#f9d3e8", "#b3c2ff"];

/**
 * The colour of someone's avatar, from their ACCOUNT, not their name: renaming
 * yourself must not change your colour.
 */
export function avatarColour(account: string): string {
  let h = 0;
  for (let i = 0; i < account.length; i++) h = (h * 31 + account.charCodeAt(i)) >>> 0;
  return TILES[h % TILES.length]!;
}
