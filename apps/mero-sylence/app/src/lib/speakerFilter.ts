export type FilterSpeaker = {
  label: string;
  name: string;
  color: string;
  /** Lines loaded so far; 0 when none of theirs are in yet. */
  lines: number;
};

/** Whether `who` leaves someone out: nothing picked, or everyone picked, is everyone. */
export function narrows(who: ReadonlySet<string>, speakers: readonly { label: string }[]): boolean {
  return who.size > 0 && speakers.some((s) => !who.has(s.label));
}

/** What the filter button reads: "Everyone", "Eve, Sam" or "3 people". */
export function filterLabel(who: ReadonlySet<string>, speakers: readonly FilterSpeaker[]): string {
  if (!narrows(who, speakers)) return "Everyone";
  const picked = speakers.filter((s) => who.has(s.label));
  if (picked.length === 0) return "Everyone";
  if (picked.length <= 2) return picked.map((s) => s.name).join(", ");
  return `${picked.length} people`;
}
