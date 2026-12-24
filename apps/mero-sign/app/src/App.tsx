import { useMemo, useState } from 'react';
import { Routes, Route, BrowserRouter } from 'react-router-dom';
import { nodeBasename as servedBasename } from '@calimero-apps/node-served';
import {
  FeedConnect,
  FeedConnectSignIn,
  useFeedConnectPending,
  useFeedSync,
} from '@calimero-apps/passkey';
import { ThemeProvider } from './contexts/ThemeContext';
import AgreementsPage from './pages/app/AgreementsPage';
import WorkspacesPage from './pages/app/WorkspacesPage';
import AgreementPage from './pages/app/AgreementPage';
import SignaturesPage from './pages/app/SignaturesPage';
import ConnectGate from './components/ConnectGate';
import NotFound from './components/NotFound';
import InvitationHandlerPopup from './components/InvitationHandlerPopup';
import InvitationPage from './components/InvitationPage';
import { useActiveWorkspace } from './lib/activeWorkspace';
import { feedApp } from './lib/feed';
import { pendingInvite } from './lib/invites';
import { useCalimero } from './lib/useCalimero';
import { SignInBody, SignInModal } from './lib/loginGate';
import { ROUTES, type Screen } from './routes';
import type { SessionDeps } from './session';
import {
  SessionProvider,
  useMaybeSignedIn,
  useSessionApi,
  type SignedIn,
} from './sessionContext';

/** Relative, so the same build runs at / and under the node's served path. */
const BASE = servedBasename(new URL(window.location.href), '/');
const nodeBasename = (): string => BASE;

/**
 * The single screen renderer.
 *
 * `App.tsx` maps the route table in `src/routes.ts` onto this, so the table is
 * the one description of what the app can show. Nothing here navigates: an
 * unauthenticated visitor is shown `ConnectGate` in place of the page, which has
 * Hyperfeed sign them in and bring them back to the URL they asked for.
 */
function Screenful({
  screen,
  authed,
  publicScreen,
}: {
  screen: Screen;
  authed: boolean;
  publicScreen: boolean;
}) {
  if (!authed && !publicScreen) {
    return <ConnectGate />;
  }

  switch (screen) {
    case 'workspaces':
      return <WorkspacesPage />;
    case 'agreements':
      return <AgreementsPage />;
    case 'agreement':
      return <AgreementPage />;
    case 'signatures':
      return <SignaturesPage />;
    case 'notFound':
      return <NotFound />;
    case 'home':
    default:
      // Signed in at `/`, the app's home is the workspace picker: an agreement
      // cannot exist outside a workspace. `resume`: once it has listed, the
      // picker replaces `/` with the workspace open last (when the node still
      // lists it) or with `/workspaces`. That is the page acting on what it
      // listed, not this renderer navigating.
      return <WorkspacesPage resume />;
  }
}

/** Connects this person's agreements to their Hyperfeed feed when it asked, and keeps the open workspace's connected. */
function FeedLink({ session }: { session: SignedIn }) {
  const app = useMemo(() => feedApp(session), [session]);
  useFeedSync(app, useActiveWorkspace());
  return (
    <FeedConnect
      {...app}
      target={session.target}
      appName="Sign"
      noun={['agreement', 'agreements']}
      env={import.meta.env}
    />
  );
}

function AppContent() {
  const { isAuthenticated } = useCalimero();
  const { api } = useSessionApi();
  const signedIn = useMaybeSignedIn();
  const [notNow, setNotNow] = useState(false);
  const [connectingFeed, notNowFeed] = useFeedConnectPending();

  // Restoring a stored session: render nothing rather than flash the
  // connect screen at someone already signed in.
  if (api.session.status === 'connecting') return null;

  // A signed-out visitor who opened an invitation link sees the invitation as
  // a page, in place of whatever the link's route shows: no front door
  // behind it and no extra click to find the sign-in. Nothing navigates, so
  // the address (under the `/<version>/` basename) is still the deep link once
  // they are signed in. "Not now" falls through to the routes and keeps the
  // token.
  if (api.session.status === 'signed-out' && !notNow && pendingInvite()) {
    return <InvitationPage onNotNow={() => setNotNow(true)} />;
  }

  if (!signedIn && connectingFeed) {
    return (
      <FeedConnectSignIn appName="Sign" onNotNow={notNowFeed}>
        <SignInBody titleId="feed-signin-title" />
      </FeedConnectSignIn>
    );
  }

  return (
    <>
      <Routes>
        {ROUTES.map((r) => (
          <Route
            key={r.path}
            path={r.path}
            element={
              <Screenful
                screen={r.screen}
                authed={isAuthenticated}
                publicScreen={r.publicScreen}
              />
            }
          />
        ))}
      </Routes>
      <SignInModal />
      {signedIn && <FeedLink session={signedIn} />}
      {/* Invitations are captured at APP level, not per page: a link can land
          on any route. Capture runs in main.tsx before React mounts, so the
          token survives the passkey sign-up, and the prompt waits for a
          session before it asks. */}
      <InvitationHandlerPopup />
    </>
  );
}

export default function App({ deps }: { deps?: SessionDeps } = {}) {
  return (
    <SessionProvider deps={deps}>
      <ThemeProvider>
        <BrowserRouter basename={nodeBasename()}>
          <AppContent />
        </BrowserRouter>
      </ThemeProvider>
    </SessionProvider>
  );
}
