import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import type { CalimeroClient, PasskeyProvider } from "@calimero-network/mero-js";
import { appSource, type AppSource, type Target } from "@calimero-apps/connect";

import type { SessionApi, SessionDeps } from "./session";
import { useResolvedSource } from "./useResolvedSource";

/** The app's session, signed in or not. */
export interface SessionValue {
  api: SessionApi;
  deps: SessionDeps;
  /** Where instances come from: the dev bundle, or the package in production. */
  source: AppSource;
  /**
   * Signed in, with the package's newest release still being read: `source` is
   * not final, so a create path waits for it. Always `false` without `resolveRelease`.
   */
  sourcePending: boolean;
}

/** What a signed-in screen needs. */
export interface SignedIn {
  client: CalimeroClient;
  accountId: string;
  target: Target;
  source: AppSource;
  sourcePending: boolean;
  passkey: () => PasskeyProvider;
  /** Run after each request: keeps the stored session current (refresh tokens are single-use). */
  after: () => void;
  signOut: () => Promise<void>;
}

export interface SessionContextOptions {
  /** The package production instances are created from. */
  appPackage: string;
  /** Used when `SessionProvider` is given none: the build's own (`passkeyDeps`). */
  defaultDeps: SessionDeps;
  /** The app's session hook (`usePasskeySession` with its own options). */
  useSession: (deps: SessionDeps) => SessionApi;
  /** Create from the newest release the node lists (`useResolvedSource`) rather than from the bare package. */
  resolveRelease?: boolean;
  /**
   * A hook the provider runs on each render, before any screen reads the
   * session: for the app's own modules that are told who is signed in.
   */
  useOnSession?: (value: SessionValue) => void;
}

/** Connects once and shares the session with every screen of an app. One per app, at module scope. */
export function createSessionContext({ appPackage, defaultDeps, useSession, resolveRelease = false, useOnSession }: SessionContextOptions) {
  const SessionContext = createContext<SessionValue | null>(null);

  function SessionProvider({ deps = defaultDeps, children }: { deps?: SessionDeps; children: ReactNode }) {
    const api = useSession(deps);
    const base = useMemo(() => appSource(deps.env, appPackage), [deps.env]);
    const signedIn = resolveRelease && api.session.status === "signed-in" ? api.session : null;
    const { source: resolved, pending } = useResolvedSource(signedIn?.client ?? null, signedIn?.accountId ?? null, base);
    const source = resolveRelease ? resolved : base;
    const sourcePending = resolveRelease && pending;
    const value = useMemo(() => ({ api, deps, source, sourcePending }), [api, deps, source, sourcePending]);
    useOnSession?.(value);
    return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
  }

  function useSessionApi(): SessionValue {
    const value = useContext(SessionContext);
    if (!value) throw new Error("useSessionApi outside <SessionProvider>");
    return value;
  }

  /** The signed-in session, or null while there is none (or outside a `SessionProvider`). */
  function useMaybeSignedIn(): SignedIn | null {
    const value = useContext(SessionContext);
    const session = value?.api.session;
    const store = value?.api.store ?? null;
    const signOut = value?.api.signOut;
    const passkey = value?.deps.passkey;
    const source = value?.source;
    const sourcePending = value?.sourcePending ?? false;
    const signedIn = session?.status === "signed-in" ? session : null;
    const client = signedIn?.client ?? null;
    const after = useCallback(() => {
      if (client) store?.sync(client);
    }, [store, client]);
    return useMemo(
      () =>
        signedIn && source && passkey && signOut
          ? {
              client: signedIn.client,
              accountId: signedIn.accountId,
              target: signedIn.target,
              source,
              sourcePending,
              passkey,
              after,
              signOut,
            }
          : null,
      [signedIn, source, sourcePending, passkey, after, signOut],
    );
  }

  /** The signed-in session; only under the route guard, which renders nothing until there is one. */
  function useSignedIn(): SignedIn {
    const value = useMaybeSignedIn();
    if (!value) throw new Error("useSignedIn without a session");
    return value;
  }

  return { SessionProvider, useSessionApi, useMaybeSignedIn, useSignedIn };
}
