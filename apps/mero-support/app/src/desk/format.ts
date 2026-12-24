// Pure helpers the console's screens share: times, the inbox views, the old console's links.
import type { Conversation } from './types';

/** An account id for people: shortened when it is an id, as it is when nobody gave it a name. */
export function short(a: string | null | undefined): string {
  return a && a.length > 20 ? `${a.slice(0, 8)}…${a.slice(-4)}` : a || '';
}

/** How long ago `ms` was: now, 5m, 3h, 2d. */
export function ago(ms: string | number, now: number = Date.now()): string {
  const s = Math.max(0, (now - Number(ms)) / 1000);
  for (const [u, n] of [['d', 86400], ['h', 3600], ['m', 60]] as const) if (s >= n) return `${Math.floor(s / n)}${u}`;
  return 'now';
}

/** A moment as "Dec 24, 14:05". */
export function when(ms: string | number): string {
  return new Date(Number(ms)).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** A clock time, "14:05". */
export function clock(ms: string | number): string {
  return new Date(Number(ms)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * The first reply is overdue. A view runs at the time of the desk's last entry, so overdue is
 * judged by this browser's clock, not the view's `breached`.
 */
export function breached(c: Pick<Conversation, 'status' | 'dueAt'>, now: number = Date.now()): boolean {
  return c.status === 'open' && c.dueAt !== '0' && Number(c.dueAt) < now;
}

/** The customer is waiting for an agent. */
export function waiting(c: Pick<Conversation, 'status' | 'lastFrom'>): boolean {
  return c.status === 'open' && c.lastFrom === 'customer';
}

/** The inbox views the sidebar lists, with the `inbox` view's filter and its label. */
export const VIEWS = [
  ['open', 'Open'],
  ['pending', 'Pending'],
  ['mine', 'Assigned to me'],
  ['unassigned', 'Unassigned'],
  ['solved', 'Solved'],
  ['closed', 'Closed'],
  ['all', 'All'],
] as const;

export type View = (typeof VIEWS)[number][0];

export const isView = (v: string | undefined): v is View => VIEWS.some(([k]) => k === v);

export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Minutes after midnight as "09:30". */
export const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** "09:30" as minutes after midnight. */
export const minutesOf = (s: string): number => {
  const [h, m] = String(s).split(':').map(Number);
  return (h ?? 0) * 60 + (m || 0);
};

/** Minutes for people: 12 min, 1.5 h, or a dash for none. */
export const duration = (m: number | null | undefined): string =>
  m == null ? '—' : m < 60 ? `${m} min` : `${(m / 60).toFixed(1)} h`;

/** The UTC offsets business hours offer: every half hour, and the quarter-hour zones in use. */
export const OFFSETS = Array.from({ length: 105 }, (_, i) => (i - 48) * 15).filter(
  (m) => m % 30 === 0 || [345, 525, 765, 825].includes(Math.abs(m)),
);

export const offsetLabel = (m: number): string => `UTC${m < 0 ? '−' : '+'}${hhmm(Math.abs(m))}`;

/**
 * Where a link to the old plain-JS console (`console/index.html#/open/12`, `#/kb/3`,
 * `#/search?q=refund`, `#/settings`) opens in the console's routes, relative to the app route.
 */
export function consoleRoute(hash: string): string {
  const h = hash.replace(/^#\/?/, '');
  const [path = '', qs = ''] = h.split('?');
  const parts = path.split('/').filter(Boolean);
  const q = new URLSearchParams(qs).get('q');
  const [first, second] = parts;
  if (!first) return '';
  if (first === 'kb') return second ? `kb/${encodeURIComponent(second)}` : 'kb';
  if (first === 'reports' || first === 'settings') return first;
  if (first === 'new') return 'inbox/open?new=1';
  if (first === 'search') return q ? `search?q=${encodeURIComponent(q)}` : 'inbox/open';
  if (isView(first)) return second ? `inbox/${first}/${encodeURIComponent(second)}` : `inbox/${first}`;
  return '';
}
