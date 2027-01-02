/** Due dates are days (`YYYY-MM-DD`), read in the viewer's own time zone. */

const two = (n: number) => String(n).padStart(2, '0');

/** `now` as a day, in this device's time zone. */
export const dayOf = (now: Date): string => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;

/** Past its day and not done. The day itself still counts as on time. */
export const isOverdue = (due: string | null, status: string, now: Date = new Date()): boolean =>
  !!due && status !== 'Done' && due < dayOf(now);

/** `Mar 1`, with the year when it is not this one. */
export function formatDay(day: string, now: Date = new Date()): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', ...(year !== now.getFullYear() && { year: 'numeric' }),
  });
}
