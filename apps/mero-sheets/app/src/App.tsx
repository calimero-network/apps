import { useCallback, useState, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ToastProvider } from '@calimero-network/mero-design';
import { FeedConnect, FeedConnectSignIn, useFeedConnectPending, signInAsked, HyperfeedDoor } from '@calimero-apps/passkey';
import { nodeBasename } from '@calimero-apps/node-served';

import AppPage from './pages/app/AppPage';
import InvitationPage from './components/InvitationPage';
import InvitationPrompt from './components/InvitationPrompt';
import SignInModal, { SignInPanel } from './components/SignInModal';
import { APP_PACKAGE, APP_ROUTE } from './config';
import { useFeedApp } from './feed';
import { pendingInvite, type AcceptedInvite } from './lib/workspaces';
import type { SessionDeps } from './session';
import { SessionProvider, useMaybeSignedIn, useSessionApi, useSignedIn } from './sessionContext';

/** Where someone signed out was going when the guard sent them to the front door. */
type FromState = { from?: string } | null;

/** Signed in, signed out, or still connecting (restoring a stored session). */
function useAuth(): { isAuthenticated: boolean; isLoading: boolean } {
  const { api } = useSessionApi();
  return {
    isAuthenticated: api.session.status === 'signed-in',
    isLoading: api.session.status === 'connecting',
  };
}

/**
 * Route guards. Restoring a stored session is asynchronous, so both wait for
 * it rather than bouncing a signed-in visitor away on the first render.
 */
function RequireAuth({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) return null;
  if (!isAuthenticated) return <Navigate to="/" replace state={{ from: pathname + search } satisfies FromState} />;
  return <>{children}</>;
}

function RedirectIfAuthed({ children }: { children: ReactNode }) {
  const from = (useLocation().state as FromState)?.from;
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) return null;
  if (isAuthenticated) return <Navigate to={from ?? APP_ROUTE} replace />;
  return <>{children}</>;
}

/** Signed out: Hyperfeed's front door, or the passkey sign-in where they came to sign in here. */
function FrontDoor() {
  const { isAuthenticated } = useAuth();
  const { session } = useSessionApi().api;
  const from = (useLocation().state as FromState)?.from;
  const [signingIn, setSigningIn] = useState(signInAsked);
  const [connectingFeed, notNow] = useFeedConnectPending();
  if (connectingFeed && !isAuthenticated) {
    return (
      <FeedConnectSignIn appName="Sheets" onNotNow={notNow}>
        <SignInPanel titleId="feed-signin-title" />
      </FeedConnectSignIn>
    );
  }
  return (
    <>
      <HyperfeedDoor
        name="Sheets"
        package={APP_PACKAGE}
        status={session.status}
        target={session.status === 'signed-out' ? session.target : null}
        client={session.status === 'signed-out' ? session.client : null}
        signingIn={signingIn}
        onSignIn={() => setSigningIn(true)}
        at={from}
        env={import.meta.env}
      />
      <SignInModal open={signingIn} onClose={() => setSigningIn(false)} />
    </>
  );
}

/**
 * The invitation prompt, mounted ABOVE the routes: a link can land on any
 * route, and a signed-out visitor goes through the sign-in first. Joining
 * navigates to the app route carrying what was joined, which the app page
 * hands to `useWorkspace().landJoined`.
 */
function AppInvitations() {
  const navigate = useNavigate();
  const onJoined = useCallback(
    (joined: AcceptedInvite) => navigate(APP_ROUTE, { state: { joined } }),
    [navigate],
  );
  return <InvitationPrompt onJoined={onJoined} />;
}

/** Connects this person's spreadsheets to their Hyperfeed feed when it asked. */
function FeedLink() {
  const { target } = useSignedIn();
  return (
    <FeedConnect
      {...useFeedApp()}
      target={target}
      appName="Sheets"
      noun={['spreadsheet', 'spreadsheets']}
      env={import.meta.env}
    />
  );
}

/**
 * A signed-out visitor who opened an invitation link sees the invitation as a
 * page, in place of whatever route the link named: no front door behind it
 * and no extra click to find the sign-in. Nothing navigates, so the address
 * (under the `/<version>/` basename) is still the deep link once they are
 * signed in, and the route guards never get the chance to bounce it to `/`.
 * "Not now" falls through to the routes and keeps the token.
 */
function InvitationGate({ children }: { children: ReactNode }) {
  const { api } = useSessionApi();
  const [notNow, setNotNow] = useState(false);
  if (api.session.status === 'signed-out' && !notNow && pendingInvite()) {
    return <InvitationPage onNotNow={() => setNotNow(true)} />;
  }
  return <>{children}</>;
}

function SignedInFeedLink() {
  return useMaybeSignedIn() && <FeedLink />;
}

export default function App({ deps }: { deps?: SessionDeps } = {}) {
  return (
    <SessionProvider deps={deps}>
      <ToastProvider>
        <BrowserRouter basename={nodeBasename(new URL(window.location.href), '/')}>
          <AppInvitations />
          {/* Above the routes: Hyperfeed opens this app on any page. */}
          <SignedInFeedLink />
          <InvitationGate>
            <Routes>
              <Route path="/" element={<RedirectIfAuthed><FrontDoor /></RedirectIfAuthed>} />
              <Route path="/login" element={<Navigate to="/" replace />} />
              <Route path={APP_ROUTE} element={<RequireAuth><AppPage /></RequireAuth>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </InvitationGate>
        </BrowserRouter>
      </ToastProvider>
    </SessionProvider>
  );
}
