import { createContext, useContext } from "react";
import { createInviteStore } from "@calimero-apps/connect";
import {
  passkeyDeps,
  usePasskeySession,
  type ListingProps,
  type SessionApi,
  type SessionDeps,
} from "@calimero-apps/passkey";

import { openable } from "./openable";

export { describeTarget, type Session, type SessionApi, type SessionDeps } from "@calimero-apps/passkey";

/** The app's name in stored keys. */
export const APP = "hyperfeed";

/** The package production instances are created from (`VITE_CALIMERO_PACKAGE` overrides it). */
export const PACKAGE = "com.calimero.hyperfeed";

export const defaultDeps: SessionDeps = passkeyDeps(import.meta.env);

/** What this app's listing page (`<AppListing>`) shows on a copy no Calimero Cloud cluster serves. */
export const LISTING: ListingProps = {
  name: "Hyperfeed",
  description: "One feed for everything your agent did and every notification your apps sent.",
  package: PACKAGE,
  dir: "hyperfeed",
  dev: import.meta.env.DEV,
};

/**
 * The sign-up invite Calimero sent someone (`https://app.hyperfeed.me/?invite=`), which an invite-only cluster asks of a
 * new account. Taken off the address as the module loads, before the router reads it.
 */
export const invites = createInviteStore(APP);
if (typeof window !== "undefined") invites.capture(window.location);

/** It joined nothing: the store drops it, spent. */
const signedUp = () => {};

/** The shared passkey session (`@calimero-apps/passkey`) for this app. */
export function useSession(deps: SessionDeps = defaultDeps): SessionApi {
  return usePasskeySession(APP, deps, { package: PACKAGE, opens: openable, invites, onJoinedAtSignUp: signedUp });
}

/** The session for every screen: provided once in `main.tsx`. */
export const SessionContext = createContext<SessionApi | null>(null);

/** The session the app was mounted with. */
export function useSessionApi(): SessionApi {
  const api = useContext(SessionContext);
  if (!api) throw new Error("useSessionApi outside <SessionContext.Provider>");
  return api;
}
