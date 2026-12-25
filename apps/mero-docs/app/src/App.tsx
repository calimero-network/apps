// Root of the app: the session (local nodes in development, the Calimero
// Cloud cluster in production), then the UI providers, then the router. Auth
// is guarded by the workspace page; useDriveWorkspace owns cache invalidation.
//
// Routes:
//   / → Hyperfeed's front door, signed out; "Sign in" there opens SignInDialog
//   /app/*             → WorkspacePage (auth-guarded shell, mounts
//                        WorkspaceLayout; screen URLs in lib/routes)
//   *                  → redirect to /
//
// Above the routes: InvitationPrompt, which offers an invitation link that
// was opened, once the person is signed in.

import React, { useCallback, useRef, useState, type ReactNode } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { FeedConnect, FeedConnectSignIn, useFeedConnectPending, useFeedSync, signInAsked, HyperfeedDoor } from '@calimero-apps/passkey';
import '@calimero-apps/passkey/passkey.css';
import { useFeedApp } from '@/calimero/feed';
import { useOpenAt } from '@/calimero/openAt';
import { CalimeroProvider, useMero } from '@/calimero/react';
import { SessionProvider, type SessionDeps } from '@/calimero/session';
import { Toaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ConfirmProvider } from '@/components/ui/confirm-dialog';
import { useAppRoute } from '@/hooks/useAppRoute';
import { DriveWorkspaceProvider } from '@/hooks/useDriveWorkspace';
import { ThemeProvider, useTheme } from '@/components/theme/ThemeProvider';
import { appPath, readReturnTo } from '@/lib/routes';
import { nodeBasename } from '@/lib/servedByNode';
import { PACKAGE_NAME } from '@/constants/config';

import { InvitationPage } from '@/components/workspace/InvitationPage';
import { ConsentReturn } from '@/components/workspace/ConsentReturn';
import { InvitationPrompt } from '@/components/workspace/InvitationPrompt';
import { SignInPanel } from '@/components/workspace/SignInPanel';
import { SignInDialog } from '@/components/workspace/SignInDialog';
import { deferInvite, inviteDeferred, joinedAtSignUpPending, pendingInvite } from '@/hooks/useNamespaceInvitation';

import WorkspacePage from './pages/workspace';

// Clears EditorStatusBar's bottom bar so a toast never covers "Saved • E2E Encrypted".
const TOAST_BOTTOM_OFFSET = 64;

/**
 * Someone signed in goes on into the app, or to the link they opened (see
 * WorkspacePage), which this tab keeps while Hyperfeed signs them in.
 */
function RedirectIfAuthed({ children }: { children: ReactNode }) {
  const { isAuthenticated, isLoading, nodeUrl } = useMero();
  // Joined at sign-up: InvitationPrompt is opening what the link named. Held
  // until this page unmounts: the router's move comes in a transition, after
  // the render that took the destination.
  const joining = useRef(false);
  if (joinedAtSignUpPending()) joining.current = true;
  if (isLoading) return null; // the auth probe is still in flight
  if (isAuthenticated && joining.current) return null;
  if (isAuthenticated)
    return <Navigate to={readReturnTo(nodeUrl ?? null) ?? '/app'} replace />;
  return <>{children}</>;
}

/**
 * Hyperfeed's front door, or, signed out with an invitation waiting, the invitation
 * as the whole page: no hero behind it, no popup, no extra click. "Not now"
 * comes back to the ordinary page, keeping the token for a later sign-in.
 */
function FrontDoor({ signingIn, onSignIn }: { signingIn: boolean; onSignIn: () => void }) {
  const { isAuthenticated, isLoading, session } = useMero();
  const [deferred, setDeferred] = useState(() => inviteDeferred());
  const [connectingFeed, notNow] = useFeedConnectPending();
  const invite = !isAuthenticated && !isLoading && !deferred ? pendingInvite() : null;
  if (invite) {
    return (
      <InvitationPage
        invite={invite}
        onNotNow={() => {
          deferInvite();
          setDeferred(true);
        }}
      />
    );
  }
  if (connectingFeed && !isAuthenticated) {
    return (
      <FeedConnectSignIn appName="Docs" onNotNow={notNow}>
        <SignInPanel invite={null} />
      </FeedConnectSignIn>
    );
  }
  return (
    <HyperfeedDoor
      name="Docs"
      package={PACKAGE_NAME}
      status={session.status}
      target={session.status === 'signed-out' ? session.target : null}
      client={session.status === 'signed-out' ? session.client : null}
      signingIn={signingIn}
      onSignIn={onSignIn}
      env={import.meta.env}
    />
  );
}

/** Connects this person's folders to their Hyperfeed feed when it asked, and keeps the open workspace's connected. */
function FeedLink() {
  const { session } = useMero();
  const { route } = useAppRoute();
  const feedApp = useFeedApp();
  useFeedSync(feedApp, route?.ws ?? null);
  if (!feedApp || session.status !== 'signed-in') return null;
  return (
    <FeedConnect
      {...feedApp}
      target={session.target}
      appName="Docs"
      noun={['folder', 'folders']}
      env={import.meta.env}
    />
  );
}

/** `*` → `/`, keeping the query (e.g. `?node=` on a dev window). */
function CatchAllRedirect() {
  const location = useLocation();
  const search = location.search;
  return <Navigate to={search ? `/${search}` : '/'} replace />;
}

// `!` is needed: sonner's own colour rules outrank plain utility classes. Only
// an error is red; a confirmation like "Link copied" keeps the card colours.
function AppToaster() {
  const { theme } = useTheme();
  return (
    <Toaster
      theme={theme}
      position="bottom-right"
      offset={{ bottom: TOAST_BOTTOM_OFFSET }}
      mobileOffset={{ bottom: TOAST_BOTTOM_OFFSET }}
      toastOptions={{
        classNames: {
          toast: '!bg-card !text-card-foreground !border-border',
          description: '!text-muted-foreground',
          error:
            '[&_[data-title]]:!text-destructive [&_[data-icon]]:!text-destructive',
        },
      }}
    />
  );
}

/**
 * The routes, under the app-level invitation prompt.
 *
 * `joins` keys the workspace: a join accepted while the workspace is already
 * open (a desktop deep link arriving on /app) must show the new workspace, and
 * navigating to the route the person is already on does not remount it. A
 * fresh mount reads the namespace list again and lands on the just-joined
 * workspace, exactly as arriving from a separate /join page used to.
 */
function AppRoutes() {
  const navigate = useNavigate();
  const location = useLocation();
  const here = useRef(location);
  here.current = location;
  const [joins, setJoins] = useState(0);
  const onJoined = useCallback(
    (workspace: string | null, folder: string | null) => {
      setJoins((n) => n + 1);
      // A link that opened a page inside the joined workspace (a document, a
      // folder) stays on it: the remount above reads it again as a member.
      const { pathname, search, hash } = here.current;
      const root = workspace ? appPath({ ws: workspace }) : null;
      if (root && (pathname === root || pathname.startsWith(`${root}/`))) {
        navigate(`${pathname}${search}${hash}`, { replace: true });
        return;
      }
      navigate(workspace ? appPath(folder ? { ws: workspace, folder } : { ws: workspace }) : '/app', {
        replace: true,
      });
    },
    [navigate],
  );
  useOpenAt();
  const [signInOpen, setSignInOpen] = useState(signInAsked);
  const closeSignIn = useCallback(() => setSignInOpen(false), []);
  const openSignIn = useCallback(() => setSignInOpen(true), []);

  return (
    <>
      <InvitationPrompt onJoined={onJoined} />
      <FeedLink />
      <SignInDialog open={signInOpen} onClose={closeSignIn} />
      <Routes>
        <Route
          path="/"
          element={
            <RedirectIfAuthed>
              <FrontDoor signingIn={signInOpen} onSignIn={openSignIn} />
            </RedirectIfAuthed>
          }
        />
        {/* The /login PAGE is gone - every app had one, every one looked
              different, and its whole content was a button the visitor had
              already pressed to get there. The path stays as a redirect so a
              bookmark lands on the front door instead of a blank route. */}
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route
          path="/app/*"
          element={
            <DriveWorkspaceProvider key={joins}>
              {/* Inside the workspace: a confirmation's body may name members. */}
              <ConfirmProvider>
                <ConsentReturn />
                <WorkspacePage />
              </ConfirmProvider>
            </DriveWorkspaceProvider>
          }
        />
        {/* `/join` included: an invitation link that landed there was
              taken by the capture at boot, and InvitationPrompt offers it
              whatever page this sends the visitor to. */}
        <Route path="*" element={<CatchAllRedirect />} />
      </Routes>
    </>
  );
}

export default function App({ deps }: { deps?: SessionDeps } = {}) {
  return (
    <ThemeProvider>
      <SessionProvider deps={deps}>
        <CalimeroProvider>
          <AppToaster />
          <TooltipProvider>
            <BrowserRouter basename={nodeBasename()}>
              <AppRoutes />
            </BrowserRouter>
          </TooltipProvider>
        </CalimeroProvider>
      </SessionProvider>
    </ThemeProvider>
  );
}
