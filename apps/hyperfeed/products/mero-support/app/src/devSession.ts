/**
 * Signing in on the devserver (`build:devserver`): no passkeys and no organizations, only the
 * devserver's development accounts and desks. The choice is kept where the old console kept
 * it, so switching between the two keeps it.
 */
const DESK = 'support.desk';
const ACCOUNT = 'support.account';
const EVENT = 'support:dev-session';

function get(k: string): string {
  try {
    return localStorage.getItem(k) ?? '';
  } catch {
    return '';
  }
}

export interface DevSession {
  desk: string;
  account: string;
}

export function readDevSession(): DevSession | null {
  const account = get(ACCOUNT);
  return account ? { desk: get(DESK), account } : null;
}

export function writeDevSession(s: DevSession): void {
  try {
    localStorage.setItem(DESK, s.desk);
    localStorage.setItem(ACCOUNT, s.account);
  } catch {
    /* private mode: this tab only */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function clearDevSession(): void {
  try {
    localStorage.removeItem(ACCOUNT);
  } catch {
    /* nothing kept */
  }
  window.dispatchEvent(new Event(EVENT));
}

export const DEV_SESSION_EVENT = EVENT;
