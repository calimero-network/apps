import {
  createSessionContext,
  signInAsked,
  type SessionValue,
} from '@calimero-apps/passkey';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import { PACKAGE_NAME } from './constants/config';
import { setSignSession } from './lib/node';
import { defaultDeps, useSession, type SessionDeps } from './session';

export type { SignedIn } from '@calimero-apps/passkey';

/** The passkey sign-in dialog. */
interface SignInDialog {
  signInOpen: boolean;
  openSignIn: () => void;
  closeSignIn: () => void;
}

const SignInDialogContext = createContext<SignInDialog | null>(null);

/**
 * The services that are not components read the same session through
 * `lib/node`'s `signSession()`: registered during render, before any screen's
 * effect reads it.
 */
function useSignSession({ api: { session, store }, deps, source }: SessionValue) {
  useMemo(() => {
    if (session.status !== 'signed-in') {
      setSignSession(null);
      return;
    }
    const { client, accountId, target } = session;
    setSignSession({
      client,
      accountId,
      target,
      source,
      passkey: deps.passkey,
      after: () => store?.sync(client),
    });
  }, [session, store, source, deps.passkey]);
}

const context = createSessionContext({
  appPackage: PACKAGE_NAME,
  defaultDeps,
  useSession,
  useOnSession: useSignSession,
});

export const { useMaybeSignedIn } = context;

/** One connection (merod local in dev, the Cloud cluster in production), shared with every screen. */
export function SessionProvider({
  deps,
  children,
}: {
  deps?: SessionDeps;
  children: ReactNode;
}) {
  const [signInOpen, setSignInOpen] = useState(signInAsked);
  const openSignIn = useCallback(() => setSignInOpen(true), []);
  const closeSignIn = useCallback(() => setSignInOpen(false), []);
  const dialog = useMemo(
    () => ({ signInOpen, openSignIn, closeSignIn }),
    [signInOpen, openSignIn, closeSignIn],
  );
  return (
    <SignInDialogContext.Provider value={dialog}>
      <context.SessionProvider deps={deps}>{children}</context.SessionProvider>
    </SignInDialogContext.Provider>
  );
}

export function useSessionApi(): SessionValue & SignInDialog {
  const value = context.useSessionApi();
  const dialog = useContext(SignInDialogContext);
  if (!dialog) throw new Error('useSessionApi outside <SessionProvider>');
  return useMemo(() => ({ ...value, ...dialog }), [value, dialog]);
}
