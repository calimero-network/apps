/**
 * The apps one sign-in to Hyperfeed also opens in this browser, without a
 * second passkey prompt (`openApps.ts` in `@calimero-apps/passkey`). Pass
 * holds passwords, so it always asks.
 */
import { CATALOG } from "./catalog";

const KEY = "hyperfeed:ask-each-app";

/** Whether the person has each app ask for the passkey, in this browser. */
export function asksEachApp(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setAsksEachApp(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    // No storage: this sign-in keeps the default.
  }
}

/** What a sign-in here asks the passkey to approve opening. */
export function openable(): readonly string[] {
  return asksEachApp() ? [] : CATALOG.filter((a) => !a.asksItself).flatMap((a) => a.package ?? []);
}
