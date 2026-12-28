import { lazy, Suspense, useState, useSyncExternalStore, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { HyperfeedDoor, signInAsked } from '@calimero-apps/passkey';
import '@calimero-apps/passkey/passkey.css';
import { nodeBasename } from '@calimero-apps/node-served';

import InvitationHost from './components/InvitationHost';
import SignInModal from './components/SignInModal';
import DevSignInModal from './components/DevSignInModal';
import { AppThemeProvider } from './theme';
import { APP_PACKAGE, APP_ROUTE, DEVSERVER, SIGN_IN_ROUTE } from './config';
import { consoleRoute } from './desk/format';
import { DEV_SESSION_EVENT, readDevSession } from './devSession';
import { SessionProvider, useSessionApi } from './sessionContext';
import type { SessionDeps } from './session';

// Loaded when first shown, so the first load carries only what its page draws: a visitor on the
// landing page does not download the console, and an agent opening the inbox does not download
// the landing page, reports, the knowledge base or settings. The inbox comes with the console.
const LandingPage = lazy(() => import('./pages/landing/LandingPage'));
const AppPage = lazy(() => import('./pages/app/console').then((m) => ({ default: m.ClusterConsole })));
const DevAppPage = lazy(() => import('./pages/app/console').then((m) => ({ default: m.DevConsole })));
const InboxPage = lazy(() => import('./pages/app/InboxPage'));
const KnowledgePage = lazy(() => import('./pages/app/KnowledgePage'));
const ReportsPage = lazy(() => import('./pages/app/ReportsPage'));
const SettingsPage = lazy(() => import('./pages/app/SettingsPage'));
const MembersPage = lazy(() => import('./pages/app/MembersPage'));

/** Every path the shared landing page serves. See src/pages/landing. */
const LANDING_PATHS = ['/', '/docs', '/preview'];

/** The console's pages, the same on a cluster and on the devserver. */
const consolePages = (
  <>
    <Route index element={<Navigate to="inbox/open" replace />} />
    <Route path="inbox" element={<Navigate to="open" replace />} />
    <Route path="inbox/:view" element={<InboxPage />} />
    <Route path="inbox/:view/:id" element={<InboxPage />} />
    <Route path="search" element={<InboxPage search />} />
    <Route path="kb" element={<KnowledgePage />} />
    <Route path="kb/:id" element={<KnowledgePage />} />
    <Route path="reports" element={<ReportsPage />} />
    <Route path="settings" element={<SettingsPage />} />
    <Route path="members" element={<MembersPage />} />
    <Route path="*" element={<Navigate to="inbox/open" replace />} />
  </>
);

/**
 * Where an old console link goes: `public/console/` sends `console/index.html#/open/12` to
 * `/app/console#/open/12`, and this maps the hash onto the new routes (keeping `?app=`).
 */
function ConsoleRedirect() {
  const { hash, search } = useLocation();
  const [path, query = ''] = consoleRoute(hash).split('?');
  const params = new URLSearchParams(search);
  for (const [k, v] of new URLSearchParams(query)) params.set(k, v);
  const qs = params.toString();
  return <Navigate to={`${APP_ROUTE}/${path}${qs ? `?${qs}` : ''}`} replace />;
}

function basename(): string {
  return nodeBasename(new URL(window.location.href), '/');
}

// ---------------------------------------------------------------- a cluster

/** Where someone signed out was going when the guard sent them to the front door. */
type FromState = { from?: string } | null;

/**
 * Route guards. The session resolves asynchronously (`connecting` while the client attests a
 * node and a stored session is restored), so both guards wait for it before redirecting;
 * otherwise a refresh on a protected route bounces a signed-in person to the front door.
 */
function RequireAuth({ children }: { children: ReactNode }) {
  const { api } = useSessionApi();
  const { pathname, search, hash } = useLocation();
  if (api.session.status === 'connecting') return null;
  if (api.session.status !== 'signed-in') {
    return <Navigate to={SIGN_IN_ROUTE} replace state={{ from: pathname + search + hash } satisfies FromState} />;
  }
  return <>{children}</>;
}

function RedirectIfAuthed({ children }: { children: ReactNode }) {
  const { api } = useSessionApi();
  const from = (useLocation().state as FromState)?.from;
  if (api.session.status === 'connecting') return null;
  if (api.session.status === 'signed-in') return <Navigate to={from ?? APP_ROUTE} replace />;
  return <>{children}</>;
}

/** The landing page, which needs no Hyperfeed; its sign-in is the front door. */
function Landing() {
  const { api } = useSessionApi();
  const navigate = useNavigate();
  return (
    <LandingPage
      onConnect={() => navigate(SIGN_IN_ROUTE)}
      isAuthenticated={api.session.status === 'signed-in'}
      onOpenApp={() => navigate(APP_ROUTE)}
    />
  );
}

/** Signed out: Hyperfeed's front door, or the passkey sign-in where they came to sign in here. */
function FrontDoor() {
  const { api } = useSessionApi();
  const from = (useLocation().state as FromState)?.from;
  const [signingIn, setSigningIn] = useState(signInAsked);
  const signedOut = api.session.status === 'signed-out' ? api.session : null;
  return (
    <>
      <HyperfeedDoor
        name="Support"
        package={APP_PACKAGE}
        status={api.session.status}
        target={signedOut?.target ?? null}
        client={signedOut?.client ?? null}
        signingIn={signingIn}
        onSignIn={() => setSigningIn(true)}
        at={from ?? APP_ROUTE}
        env={import.meta.env}
      />
      {signingIn && <SignInModal onClose={() => setSigningIn(false)} />}
    </>
  );
}

function ClusterApp({ deps }: { deps?: SessionDeps }) {
  return (
    <SessionProvider deps={deps}>
      <AppThemeProvider>
        <BrowserRouter basename={basename()}>
          {/* An invitation link can land on ANY route, so the invitation screens wrap the
              router's outlet: while one is pending they stand in for the route, and joining
              goes to the route the link opened. */}
          <InvitationHost>
            <Suspense fallback={null}>
              <Routes>
                {LANDING_PATHS.map((p) => (
                  <Route
                    key={p}
                    path={p}
                    element={
                      p === '/' ? (
                        <RedirectIfAuthed>
                          <Landing />
                        </RedirectIfAuthed>
                      ) : (
                        <Landing />
                      )
                    }
                  />
                ))}
                <Route path={SIGN_IN_ROUTE} element={<RedirectIfAuthed><FrontDoor /></RedirectIfAuthed>} />
                <Route path={`${APP_ROUTE}/console`} element={<ConsoleRedirect />} />
                <Route
                  path={APP_ROUTE}
                  element={
                    <RequireAuth>
                      <AppPage />
                    </RequireAuth>
                  }
                >
                  {consolePages}
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </InvitationHost>
        </BrowserRouter>
      </AppThemeProvider>
    </SessionProvider>
  );
}

// ---------------------------------------------------------------- the devserver

function subscribeDev(on: () => void) {
  window.addEventListener(DEV_SESSION_EVENT, on);
  window.addEventListener('storage', on);
  return () => {
    window.removeEventListener(DEV_SESSION_EVENT, on);
    window.removeEventListener('storage', on);
  };
}
const devSignedIn = () => readDevSession() !== null;

function useDevSignedIn(): boolean {
  return useSyncExternalStore(subscribeDev, devSignedIn);
}

function DevLanding() {
  const signedIn = useDevSignedIn();
  const navigate = useNavigate();
  const [signingIn, setSigningIn] = useState(false);
  return (
    <>
      <LandingPage
        onConnect={() => setSigningIn(true)}
        isAuthenticated={signedIn}
        onOpenApp={() => navigate(APP_ROUTE)}
      />
      {signingIn && <DevSignInModal onClose={() => setSigningIn(false)} />}
    </>
  );
}

function DevRequire({ children }: { children: ReactNode }) {
  return useDevSignedIn() ? <>{children}</> : <Navigate to="/" replace />;
}

function DevApp() {
  const signedIn = useDevSignedIn();
  return (
    <AppThemeProvider>
      <BrowserRouter basename={basename()}>
        <Suspense fallback={null}>
          <Routes>
            <Route path="/" element={signedIn ? <Navigate to={APP_ROUTE} replace /> : <DevLanding />} />
            <Route path="/docs" element={<DevLanding />} />
            <Route path="/preview" element={<DevLanding />} />
            <Route path="/login" element={<Navigate to="/" replace />} />
            <Route path={`${APP_ROUTE}/console`} element={<ConsoleRedirect />} />
            <Route
              path={APP_ROUTE}
              element={
                <DevRequire>
                  <DevAppPage />
                </DevRequire>
              }
            >
              {consolePages}
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </AppThemeProvider>
  );
}

/**
 * The console. A production or cluster build signs agents in with a passkey and opens the help
 * desk of their organization; a `build:devserver` build signs in as a development account.
 */
export default function App({ deps }: { deps?: SessionDeps } = {}) {
  return DEVSERVER ? <DevApp /> : <ClusterApp deps={deps} />;
}
