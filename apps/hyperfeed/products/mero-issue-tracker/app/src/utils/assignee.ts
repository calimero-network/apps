/**
 * Who an issue is assigned to. The contract keeps free text, by convention an
 * account id, and tells that account's feed; people type and read names.
 */

/** What to store for `text`: the account of the one member it names, else the text as typed. */
export function assigneeOf(text: string, names: ReadonlyMap<string, string>): string {
  const typed = text.trim();
  if (!typed || names.has(typed)) return typed;
  const named = [...names].filter(([, name]) => name.trim().toLowerCase() === typed.toLowerCase());
  return named.length === 1 ? named[0][0] : typed;
}

/** Every stored value that means `text`: the account, and the name an earlier version stored in its place. */
export function assigneeValues(text: string, names: ReadonlyMap<string, string>): string[] {
  const stored = assigneeOf(text, names);
  if (!stored) return [];
  return [...new Set([stored, names.get(stored)?.trim() ?? '', text.trim()])].filter(Boolean);
}
