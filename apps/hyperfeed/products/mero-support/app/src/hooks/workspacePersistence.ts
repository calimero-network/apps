/**
 * Organization/desk selection persistence.
 *
 * Only writes from explicit selection paths (picker, create, join) populate
 * these keys. The plain-JS console kept the desk it had open under
 * `support.app` (and took `?app=` from a link); `takeLegacyDesk` hands that
 * desk over once, so an agent who used the old console lands on the same desk.
 */
const LEGACY_DESK_KEY = 'support.app';
const ACTIVE_ORG_KEY = 'support:activeOrg:v1';
const activeDeskKey = (nsId: string) => `support:activeDesk:v1:${nsId}`;

function readLs(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLs(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable - selection just isn't persisted */
  }
}

export function readActiveOrg(): string | null {
  return readLs(ACTIVE_ORG_KEY);
}
export function writeActiveOrg(id: string | null): void {
  writeLs(ACTIVE_ORG_KEY, id);
}
/** The desk a link (`?app=`) or the old console named, once; `null` for none. */
export function takeLegacyDesk(location: Pick<Location, 'search'> = window.location): string | null {
  const linked = new URLSearchParams(location.search).get('app');
  const stored = readLs(LEGACY_DESK_KEY);
  writeLs(LEGACY_DESK_KEY, null);
  return linked || stored;
}

export function readActiveDesk(nsId: string): string | null {
  return readLs(activeDeskKey(nsId));
}
export function writeActiveDesk(nsId: string, id: string | null): void {
  writeLs(activeDeskKey(nsId), id);
}

export function clearPersistedSelection(): void {
  writeLs(ACTIVE_ORG_KEY, null);
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('support:activeDesk:') || k.startsWith('support:name-set:'))) {
        localStorage.removeItem(k);
      }
    }
  } catch { /* storage unavailable */ }
}

/** Fired when an invitation was redeemed into `org`: the organization hook opens it. */
export const JOINED_EVENT = 'support:joined';

/** Remember `org` as the active workspace and tell a mounted workspace hook. */
export function announceJoined(org: string): void {
  writeActiveOrg(org);
  window.dispatchEvent(new CustomEvent<string>(JOINED_EVENT, { detail: org }));
}
