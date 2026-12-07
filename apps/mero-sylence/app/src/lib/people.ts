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

/** Up to two letters for an avatar: "Eve Lee" -> "AL", unnamed -> from the id. */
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

/**
 * A hue for someone's avatar, from their ACCOUNT, not their name: renaming
 * yourself must not change your colour, and two people who pick the same name
 * still look different.
 */
export function avatarHue(account: string): number {
  let h = 0;
  for (let i = 0; i < account.length; i++) h = (h * 31 + account.charCodeAt(i)) >>> 0;
  return h % 360;
}

/** The longest name a person can set for themselves. */
export const MAX_NAME_LENGTH = 60;

/** Why `name` can't be saved as someone's name, or null when it can (trimmed, 1–60 characters). */
export function nameProblem(name: string): string | null {
  const clean = name.trim();
  if (!clean) return "Enter a name.";
  if (clean.length > MAX_NAME_LENGTH) return `Use ${MAX_NAME_LENGTH} characters or fewer.`;
  return null;
}
