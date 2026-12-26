/**
 * The apps one sign-in to Hyperfeed also opens in this browser, without a
 * second passkey prompt (`openApps.ts` in `@calimero-apps/passkey`). Pass
 * holds passwords, so it always asks.
 */
import { CORE_PACKAGES } from "./apps";

const KEY = "hyperfeed:ask-each-app";
const ASKS_ITSELF = "com.calimero.mero-pass";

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
  return asksEachApp() ? [] : CORE_PACKAGES.filter((pkg) => pkg !== ASKS_ITSELF);
}
