import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ManageInHomeLink, NativeApproval } from "@calimero-apps/passkey";
import { finishNativeSignIn, pendingNativeApproval, pendingNativeSignIn } from "@calimero-apps/passkey/native";

import { AppFooter } from "./AppFooter";
import { Tutorial, tutorialSeen } from "./Tutorial";
import { usePresence } from "./usePresence";
import { InfoPage, NotFound } from "./InfoPages";
import { InstallPage } from "./InstallPage";
import { Landing, LandingPage } from "./Landing";
import { screenKey, useScrollReset } from "./lib/scrollReset";
import { MeetingPage } from "./MeetingPage";
import type { SearchFrom } from "./generated/client";
import { MeetingsList } from "./MeetingsList";
import { SharedExcerptPage } from "./SharedExcerpt";
import { UploadRecording } from "./UploadRecording";
import { forgetWorkspaceRecordings, pruneRecordings } from "./useRecording";
import { OpenActions } from "./OpenActions";
import { FoldersPage } from "./Folders";
import { FolderPage } from "./FolderPage";
import { PeoplePage } from "./PeoplePage";
import { ProfilePage } from "./ProfilePage";
import { BillingPage } from "./BillingPage";
import { BILLING_ENABLED, bindBillingWorkspace } from "./lib/billing";
import { InvitationHost, SignInModal, SignInPanel } from "./SignIn";
import { WorkspacePicker } from "./WorkspacePicker";
import { listWorkspaces } from "./lib/orgs";
import { useShareConsentReturn } from "./useShareConsent";
import { finishWorkspaceDeletion, pendingWorkspaceDeletion, type DeletionReturn } from "./lib/manage";
import { NATIVE_APPROVE_CALLBACK, NATIVE_CALLBACK, newAccountRequest, newWorkspaceRequest, signInIntent } from "./native";
import { CreateNamedWorkspace } from "./CreateNamedWorkspace";
import { TeamNamespace, useSpaceNames } from "./names";
import { linkedWorkspace, useRoute } from "./route";
import { PRODUCT, type SessionDeps } from "./session";
import { SessionProvider, useMaybeSignedIn, useSessionApi, useSignedIn } from "./sessionContext";
import { Icon, useTheme, type Theme } from "./ui";
import { useActiveWorkspace } from "./useActiveWorkspace";
import "./shell.css";
import { useRead, useWorkspace } from "./useWorkspace";

export function App({ deps }: { deps?: SessionDeps } = {}) {
  return (
    <SessionProvider deps={deps}>
      <Root />
    </SessionProvider>
  );
}

function Root() {
  const [theme, setTheme] = useTheme();
  const [joined, setJoined] = useState(0);
  const onJoined = useCallback(() => setJoined((n) => n + 1), []);
  // The extension's handoffs come first: they stand in for the whole app.
  if (pendingNativeApproval()) {
    return (
      <Centered>
        <NativeApproval appName={`the ${PRODUCT} extension`} callback={NATIVE_APPROVE_CALLBACK} />
      </Centered>
    );
  }
  if (pendingNativeSignIn()) return <ExtensionSignIn />;
  return (
    <InvitationHost onJoined={onJoined}>
      <Screen key={joined} theme={theme} setTheme={setTheme} />
    </InvitationHost>
  );
}

/**
 * The extension opened this page to sign in (`#native-sign-in`, see
 * `native.ts`). Signed out: the passkey sign-in, said to be for the extension.
 * Signed in with no workspace yet: the person makes one here first, while the
 * page still holds the session (after the handoff it does not, so sending them
 * to the page later would mean signing in again). Then the session goes to the
 * extension, sealed to its key, and is forgotten here; Chrome closes the window
 * as the callback loads.
 */
export function ExtensionSignIn() {
  const { api } = useSessionApi();
  const session = api.session;
  const signedIn = useMaybeSignedIn();
  const [handed, setHanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** `null` until known; `true` shows the workspace step before the handoff. */
  const [needsWorkspace, setNeedsWorkspace] = useState<boolean | null>(null);
  const started = useRef(false);
  const creating = signInIntent() === "create";
  const signingUp = signInIntent() === "signup";

  // Only a new workspace keeps the window open: a plain sign-in hands the session
  // over at once and the window closes; the extension offers workspaces itself.
  // A new account from the extension may bring its first workspace's name.
  const account = signingUp ? newAccountRequest() : null;
  useEffect(() => {
    if (!signedIn || needsWorkspace !== null) return;
    setNeedsWorkspace(creating || !!account?.ws);
  }, [signedIn, needsWorkspace, creating, account?.ws]);
  const named = creating ? newWorkspaceRequest() : account?.ws ? { name: account.ws, self: account.name } : null;

  useEffect(() => {
    if (session.status !== "signed-in" || needsWorkspace !== false || started.current) return;
    started.current = true;
    finishNativeSignIn({
      client: session.client,
      callback: NATIVE_CALLBACK,
      forgetHere: () => api.store?.clear(),
    })
      .then((done) => setHanded(done))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [session, api.store, needsWorkspace]);

  // A workspace named in the extension: no sign-in form, just the passkey prompt,
  // started at once (the window opens focused). The panel is the fallback.
  if (session.status === "signed-out" && account) {
    return (
      <Centered>
        <PasskeyOnly
          title="Create your passkey"
          line={account.ws ? `For your account and “${account.ws}”.` : "For your new account."}
          run={() => api.signUp(account.name || undefined, account.label ? { passkeyLabel: account.label } : undefined)}
        />
      </Centered>
    );
  }
  if (session.status === "signed-out" && (named || !signingUp)) {
    return (
      <Centered>
        <PasskeyOnly
          title="Sign in with your passkey"
          line={named ? `To create “${named.name}”.` : `For the ${PRODUCT} extension.`}
          run={() => api.signIn()}
        />
      </Centered>
    );
  }

  if (session.status === "signed-in" && needsWorkspace === true && named) {
    return (
      <Centered>
        <CreateNamedWorkspace request={named} onDone={() => setNeedsWorkspace(false)} />
      </Centered>
    );
  }

  if (session.status === "signed-in" && needsWorkspace === true) {
    return (
      <Centered>
        <section className="handoff-workspace" data-testid="extension-workspace" aria-labelledby="handoff-title">
          <div className="card handoff">
            <h1 id="handoff-title">{creating ? "Create a workspace" : "Create your first workspace"}</h1>
            <p className="empty">
              The extension saves the meetings you record to a workspace. Start one now, and the extension
              switches to it when this window closes.
            </p>
            <button type="button" className="btn ghost" onClick={() => setNeedsWorkspace(false)}>
              {creating ? "Cancel" : "Skip for now"}
            </button>
          </div>
          <WorkspacePicker createOnly={creating} onOpen={() => setNeedsWorkspace(false)} />
        </section>
      </Centered>
    );
  }

  return (
    <Centered>
      <section className="card handoff" data-testid="extension-signin" aria-labelledby="handoff-title">
        <div className="handoff-mark" aria-hidden="true">
          <Icon name="puzzle" size={22} />
        </div>
        {session.status === "signed-in" ? (
          handed ? (
            <>
              <h1 id="handoff-title">You are signed in</h1>
              <p className="empty">The {PRODUCT} extension has your session. You can close this tab.</p>
            </>
          ) : (
            <>
              <h1 id="handoff-title">Signing you in to the {PRODUCT} extension…</h1>
              <p className="empty">This takes a moment. Keep this window open.</p>
            </>
          )
        ) : (
          <>
            <h1 id="handoff-title">
              {signingUp ? `Create your account for the ${PRODUCT} extension` : `Sign in to the ${PRODUCT} extension`}
            </h1>
            <p className="empty">
              {signingUp
                ? "Create an account with a passkey here, then make your first workspace. The extension saves the transcripts of the calls you record there, as you."
                : "Use your passkey here, or create an account if you are new. The extension then saves the transcripts of the calls you record to your workspaces, as you."}
            </p>
            {session.status === "connecting" ? <p className="empty">Connecting…</p> : <SignInPanel titleId="handoff-panel-title" />}
          </>
        )}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
      </section>
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <main className="centered">{children}</main>;
}

/** Whichever state the session is in. */
function Screen({ theme, setTheme }: { theme: Theme; setTheme: (t: Theme) => void }) {
  const { api } = useSessionApi();
  const signedIn = useMaybeSignedIn();
  const [signingIn, setSigningIn] = useState(false);
  const [route, go] = useRoute();
  useScrollReset(screenKey(!!signedIn, route));
  // Signed in, the sign-in popup is done with: logging out later must not reopen it.
  useEffect(() => {
    if (signedIn) setSigningIn(false);
  }, [signedIn]);
  // A shared excerpt reads the same for everyone, signed in or out: the page calls the
  // workspace as its share link's anonymous visitor, never as the signed-in account.
  if (route.page === "shared") return <SharedExcerptPage target={route.target} theme={theme} setTheme={setTheme} />;
  // Signed in, `#/home` is the landing page with the way back to the dashboard.
  if (route.page === "home" && signedIn) {
    return <Landing onDashboard={() => go({ page: "meetings" })} />;
  }
  // Help, pricing, the legal pages and the 404 read the same signed in or out, in the landing's frame.
  if (route.page === "doc" || route.page === "notfound") {
    return (
      <>
        <LandingPage onSignIn={signedIn ? undefined : () => setSigningIn(true)}>
          {route.page === "doc" ? <InfoPage doc={route.doc} /> : <NotFound />}
        </LandingPage>
        {!signedIn && <SignInModal open={signingIn} onClose={() => setSigningIn(false)} />}
      </>
    );
  }
  if (api.session.status === "connecting") {
    return (
      <Shell>
        <div className="card">
          <p className="empty">Connecting…</p>
        </div>
      </Shell>
    );
  }
  if (!signedIn) {
    return (
      <>
        <SignedOutPages onSignIn={() => setSigningIn(true)} />
        <SignInModal open={signingIn} onClose={() => setSigningIn(false)} />
      </>
    );
  }
  return (
    <SignedInApp
      key={signedIn.accountId}
      theme={theme}
      setTheme={setTheme}
      onLogout={() => {
        // Recordings kept in this browser are the signed-in person's; they go when they sign out.
        void forgetWorkspaceRecordings();
        void signedIn.signOut();
      }}
    />
  );
}

/** Signed out: the front door, or the extension's install page (`#/install`). */
function SignedOutPages({ onSignIn }: { onSignIn: () => void }) {
  const [route, go] = useRoute();
  if (route.page === "install") {
    return (
      <LandingPage onSignIn={onSignIn}>
        <InstallPage onSignIn={onSignIn} />
      </LandingPage>
    );
  }
  return <Welcome onSignIn={onSignIn} onInstall={() => go({ page: "install" })} />;
}

/** The front door when signed out. */
export function Welcome({ onSignIn, onInstall }: { onSignIn: () => void; onInstall?: () => void }) {
  return <Landing onSignIn={onSignIn} onInstall={onInstall} />;
}

/** Signed in: the workspace picker, or the open workspace. */
function SignedInApp({ theme, setTheme, onLogout }: { theme: Theme; setTheme: (t: Theme) => void; onLogout: () => void }) {
  const { active, open, leaving } = useActiveWorkspace();
  const [lostNotice, setLostNotice] = useState(false);
  const { client, source, after, accountId } = useSignedIn();
  const [route, go] = useRoute();
  /** `#/w/<appId>/delete` (the extension's "Delete"): the picker, with that workspace's delete dialog. */
  const deleteAppId = route.page === "delete" ? route.appId : null;
  // Back from the node's consent page with a workspace deletion: what came of it, before
  // anything opens the workspace that may be gone.
  const [resuming, setResuming] = useState(() => pendingWorkspaceDeletion());
  const [deleted, setDeleted] = useState<DeletionReturn | null>(null);
  const activeId = active?.appId ?? null;
  useEffect(() => {
    if (!resuming) return;
    finishWorkspaceDeletion(client)
      .then((r) => {
        if (!r) return;
        if (r.approved && r.appId) {
          void forgetWorkspaceRecordings(r.appId);
          if (activeId === r.appId) open(null);
        }
        setDeleted(r);
      })
      .catch(() => undefined)
      .finally(() => {
        setResuming(false);
        after();
      });
    // Once, on load: `open` is a fresh function each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, resuming]);
  const deletedNotice = deleted && (
    <div className="notice" role="status" data-testid="delete-result">
      <span>{deleted.message}</span>{" "}
      <button type="button" className="btn small ghost" onClick={() => setDeleted(null)}>
        Dismiss
      </button>
    </div>
  );
  // How Sylence works: by itself the first time on this browser, then from the menu.
  const [tutorial, setTutorial] = useState(() => !tutorialSeen());
  const showTutorial = useCallback(() => setTutorial(true), []);
  const tutorialDialog = <Tutorial open={tutorial} onClose={() => setTutorial(false)} />;

  // A link to another workspace (`#/w/<appId>/...`, from the extension) opens it,
  // if this account reaches it; the picker shows otherwise.
  useEffect(() => {
    const wanted = linkedWorkspace(window.location.hash);
    if (!wanted || wanted === active?.appId || deleteAppId) return;
    let live = true;
    listWorkspaces(client, source)
      .then((rows) => {
        const row = rows.find((w) => w.appId === wanted);
        if (live && row) open({ appId: row.appId, org: row.org });
      })
      .catch(() => undefined)
      .finally(after);
    return () => {
      live = false;
    };
    // `open` is a fresh function each render; the link is read once per workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, source, after, active?.appId, deleteAppId]);

  if (leaving) return null;

  if (resuming) {
    return (
      <Shell>
        <div className="card" role="status">
          <p className="empty">Finishing the deletion…</p>
        </div>
      </Shell>
    );
  }

  if (!active || deleteAppId) {
    return (
      <Shell
        right={<Menu me={accountId} theme={theme} setTheme={setTheme} onLogout={onLogout} onShowTutorial={showTutorial} />}
        footer={<AppFooter workspace={false} onShowTutorial={showTutorial} />}
        enter="out"
      >
        {tutorialDialog}
        {route.page === "install" ? (
          <InstallPage onBack={() => go({ page: "meetings" })} backLabel="Your workspaces" />
        ) : route.page === "profile" ? (
          <ProfilePage workspaceName={null} onBack={() => go({ page: "meetings" })} onLogout={onLogout} />
        ) : route.page === "billing" && BILLING_ENABLED ? (
          <BillingPage workspaceName={null} onBack={() => go({ page: "meetings" })} />
        ) : (
          <>
            {deletedNotice}
            {lostNotice && (
              <div className="card" role="status">
                <p className="empty">You no longer have access to that workspace.</p>
              </div>
            )}
            <WorkspacePicker
              onOpen={(w) => {
                setLostNotice(false);
                setDeleted(null);
                if (deleteAppId) window.location.hash = "";
                open(w);
              }}
              deleteAppId={deleteAppId}
              onDeleteClosed={deleteAppId ? () => go({ page: "meetings" }) : undefined}
            />
          </>
        )}
      </Shell>
    );
  }

  return (
    <TeamNamespace key={active.appId} org={active.org}>
      <WorkspaceView
        appId={active.appId}
        org={active.org}
        knownName={active.name}
        theme={theme}
        setTheme={setTheme}
        onSwitchWorkspace={() => {
          window.location.hash = "";
          open(null);
        }}
        onLost={() => {
          window.location.hash = "";
          setLostNotice(true);
          open(null);
        }}
        onLogout={onLogout}
        onShowTutorial={showTutorial}
        notice={deletedNotice || null}
      />
      {tutorialDialog}
    </TeamNamespace>
  );
}

/**
 * The signed-in frame: the brand (it opens the home page), the workspace's
 * name, the account menu; the footer under everything. The node's security
 * badge lives on the Profile page, not up here.
 */
function Shell({
  children,
  left,
  right,
  footer,
  enter,
}: {
  children: ReactNode;
  left?: ReactNode;
  right?: ReactNode;
  footer?: ReactNode;
  /** How the page arrives: `in` opening a workspace, `out` back to all of them. */
  enter?: "in" | "out";
}) {
  return (
    <div className="app-frame">
      <div className="wrap">
        <header className="topbar">
          <div className="brand">
            <a className="brand-link" href="#/home" title={`${PRODUCT} home page`}>
              <img src="./favicon.svg" alt="" width={26} height={26} />
              <span className="brand-name">{PRODUCT}</span>
            </a>
            {left}
          </div>
          <div className="topbar-right">{right}</div>
        </header>
        {enter ? <div className={`view-enter ${enter}`}>{children}</div> : children}
      </div>
      {footer}
    </div>
  );
}

function WorkspaceView({
  appId,
  org,
  knownName,
  theme,
  setTheme,
  onSwitchWorkspace,
  onLost,
  onLogout,
  onShowTutorial,
  notice = null,
}: {
  appId: string;
  org: string | null;
  /** The name it was opened under, until the workspace list answers. */
  knownName?: string;
  theme: Theme;
  setTheme: (t: Theme) => void;
  onSwitchWorkspace: () => void;
  onLost: () => void;
  onLogout: () => void;
  onShowTutorial: () => void;
  /** What came of a deletion this tab asked for (not approved, while the workspace stays open). */
  notice?: ReactNode;
}) {
  const { client: calimero, source, accountId, after } = useSignedIn();
  const lostHere = useCallback(() => {
    // Recordings of a workspace this account no longer reaches are not kept.
    void forgetWorkspaceRecordings(appId);
    onLost();
  }, [appId, onLost]);
  const workspace = useWorkspace(appId, lostHere);
  // Billing's calls go through the open workspace (lib/billing.ts).
  useEffect(() => {
    bindBillingWorkspace(workspace.client);
    return () => bindBillingWorkspace(null);
  }, [workspace.client]);
  // Back from the node's consent page with public sharing turned on or off.
  const shareConsent = useShareConsentReturn(appId, workspace.act);
  const [route, go] = useRoute();
  const meetings = useRead(workspace.client, workspace.version, (c) => c.listMeetings(), []);
  const [owner, setOwner] = useState<string | null>(null);
  const [name, setName] = useState<string>(knownName ?? "");
  const [uploading, setUploading] = useState(false);
  /** What the last upload could not keep (its audio), shown over the meeting it opened. */
  const [uploadNote, setUploadNote] = useState<{ meetingId: string; note: string } | null>(null);

  useEffect(() => {
    let live = true;
    listWorkspaces(calimero, source)
      .then((rows) => {
        const row = rows.find((w) => w.appId === appId);
        if (!live || !row) return;
        setOwner(row.owner);
        setName(row.name);
      })
      .catch(() => undefined)
      .finally(after);
    return () => {
      live = false;
    };
  }, [calimero, source, appId, after]);

  const openActions = meetings.data?.reduce((n, m) => n + m.openActions, 0) ?? 0;
  // A recording kept in this browser whose meeting is gone, or whose audio was removed or
  // replaced (here or on another device), is dropped once the list says so.
  // The list holds the newest 1,000 meetings: past that it cannot say what older ones keep.
  const keptAudio = meetings.data && meetings.data.length < 1_000 ? meetings.data.flatMap((m) => (m.audio ? [m.audio.blob] : [])).sort().join(",") : null;
  useEffect(() => {
    if (keptAudio !== null) void pruneRecordings(appId, new Set(keptAudio ? keptAudio.split(",") : []));
  }, [appId, keptAudio]);
  const searchClient = workspace.client;
  const searchTranscripts = useCallback(
    async (query: string, from?: SearchFrom | null) => {
      if (!searchClient) return { hits: [], more: false, next: null, scanned: 0 };
      try {
        return await searchClient.search({ query, limit: 30, from });
      } finally {
        after();
      }
    },
    [searchClient, after],
  );

  return (
    <Shell
      right={
        <Menu
          me={accountId}
          theme={theme}
          setTheme={setTheme}
          org={org}
          onSwitchWorkspace={onSwitchWorkspace}
          onLogout={onLogout}
          onShowTutorial={onShowTutorial}
        />
      }
      footer={<AppFooter onShowTutorial={onShowTutorial} />}
      enter="in"
    >
      {notice}
      {shareConsent.result && (
        <p className="notice" role="status" data-testid="share-consent-result">
          <span>{shareConsent.result.message}</span>{" "}
          <button type="button" className="btn small ghost" onClick={shareConsent.dismiss}>
            Dismiss
          </button>
        </p>
      )}
      <div className="ws-bar" data-testid="workspace-bar">
        <span className="ws-dot" aria-hidden="true">
          {(name || "W").slice(0, 1).toUpperCase()}
        </span>
        <span className="ws-bar-name" data-testid="workspace-switcher" title={name}>
          {name || "Workspace"}
        </span>
        <button type="button" className="ws-bar-switch" onClick={onSwitchWorkspace}>
          <Icon name="list" size={14} /> Switch workspace
        </button>
      </div>
      {(route.page === "meetings" || route.page === "actions" || route.page === "folders" || route.page === "people") && (
        <nav className="tabs" role="tablist">
          <button
            role="tab"
            aria-selected={route.page === "meetings"}
            className={route.page === "meetings" ? "tab active" : "tab"}
            onClick={() => go({ page: "meetings" })}
          >
            Meetings
          </button>
          <button
            role="tab"
            aria-selected={route.page === "actions"}
            className={route.page === "actions" ? "tab active" : "tab"}
            onClick={() => go({ page: "actions" })}
          >
            Open action items
            {openActions > 0 && <span className="count">{openActions}</span>}
          </button>
          <button
            role="tab"
            aria-selected={route.page === "folders"}
            className={route.page === "folders" ? "tab active" : "tab"}
            onClick={() => go({ page: "folders" })}
          >
            Collections
          </button>
          <button
            role="tab"
            aria-selected={route.page === "people"}
            className={route.page === "people" ? "tab active" : "tab"}
            onClick={() => go({ page: "people" })}
          >
            People
          </button>
        </nav>
      )}
      {route.page === "people" && <PeoplePage appId={appId} workspaceName={name} onLeft={onSwitchWorkspace} />}
      {route.page === "profile" && <ProfilePage workspaceName={name} onBack={() => go({ page: "meetings" })} onSwitchWorkspace={onSwitchWorkspace} onLogout={onLogout} />}
      {route.page === "billing" && BILLING_ENABLED && <BillingPage workspaceName={name} onBack={() => go({ page: "meetings" })} />}
      {route.page === "meetings" && (
        <MeetingsList
          meetings={meetings.data}
          error={meetings.error}
          onRetry={meetings.retry}
          onOpen={(id, seq) => go(seq === undefined ? { page: "meeting", id } : { page: "meeting", id, seq })}
          searchTranscripts={searchTranscripts}
          onUpload={() => setUploading(true)}
        />
      )}
      {uploading && (
        <UploadRecording
          workspace={workspace}
          onClose={() => setUploading(false)}
          onDone={(id, note) => {
            setUploading(false);
            setUploadNote(note ? { meetingId: id, note } : null);
            go({ page: "meeting", id });
          }}
        />
      )}
      {route.page === "install" && <InstallPage onBack={() => go({ page: "meetings" })} backLabel="All meetings" />}
      {route.page === "actions" && <OpenActions workspace={workspace} onOpen={(id) => go({ page: "meeting", id })} />}
      {route.page === "folders" && <FoldersPage workspace={workspace} onOpen={(id) => go({ page: "folder", id })} />}
      {route.page === "folder" && (
        <FolderPage
          key={route.id}
          workspace={workspace}
          folderId={route.id}
          tab={route.tab}
          onTab={(tab) => go({ page: "folder", id: route.id, tab })}
          onBack={() => go({ page: "folders" })}
          onOpenMeeting={(id, seq) => go(seq === undefined ? { page: "meeting", id } : { page: "meeting", id, seq })}
        />
      )}
      {route.page === "meeting" && uploadNote?.meetingId === route.id && (
        <p className="notice" role="status">
          {uploadNote.note}{" "}
          <button type="button" className="btn small ghost" onClick={() => setUploadNote(null)}>
            Dismiss
          </button>
        </p>
      )}
      {route.page === "meeting" && (
        <MeetingPage
          key={route.id}
          workspace={workspace}
          meetingId={route.id}
          focusSeq={route.seq}
          me={accountId}
          isOwner={owner === accountId}
          onBack={() => go({ page: "meetings" })}
        />
      )}
    </Shell>
  );
}

const THEMES = ["system", "light", "dark"] as const;
/** The longest name a person can give themselves. */
const NAME_MAX = 48;

/** Your avatar in the top bar: your name, theme, switch workspace, log out. */
function Menu({
  me,
  org,
  theme,
  setTheme,
  onSwitchWorkspace,
  onLogout,
  onShowTutorial,
}: {
  me?: string | null;
  org?: string | null;
  theme: Theme;
  setTheme: (t: Theme) => void;
  onSwitchWorkspace?: () => void;
  onLogout: () => void;
  onShowTutorial?: () => void;
}) {
  const { api } = useSessionApi();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const menuPresence = usePresence(open);
  const ref = useRef<HTMLDivElement>(null);
  const { nameOf, publish } = useSpaceNames();

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div className="menu" ref={ref}>
      <button className="menu-button" aria-label="account menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="profile-icon">
          <Icon name="user" size={18} />
        </span>
      </button>
      {menuPresence.mounted && (
        <div className={`menu-panel glass-float${menuPresence.closing ? " closing" : ""}`} role="menu">
          {me && (org || nameOf(me)) && (
            <div className="menu-section">
              {renaming === null ? (
                <div className="menu-name-row" data-testid="my-name">
                  <span className={nameOf(me) ? "menu-name-text" : "menu-name-text dim"} title={nameOf(me) ?? undefined}>
                    {nameOf(me) ?? "Set your name"}
                  </span>
                  {org && (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={nameOf(me) ? "Change your name" : "Set your name"}
                      onClick={() => setRenaming(nameOf(me) ?? "")}
                    >
                      <Icon name="pen" size={14} />
                    </button>
                  )}
                </div>
              ) : (
                <form
                  className="menu-name-row editing"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!renaming.trim()) return;
                    publish(me, renaming.trim().slice(0, NAME_MAX));
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setRenaming(null))}
                >
                  <input
                    aria-label="your name"
                    autoFocus
                    maxLength={NAME_MAX}
                    placeholder="Your name"
                    value={renaming}
                    onChange={(e) => setRenaming(e.target.value)}
                  />
                  <button type="submit" className="icon-btn" aria-label="Save name" disabled={!renaming.trim()}>
                    <Icon name="check" size={14} />
                  </button>
                  <button type="button" className="icon-btn" aria-label="Cancel" onClick={() => setRenaming(null)}>
                    <Icon name="x" size={14} />
                  </button>
                </form>
              )}
            </div>
          )}
          <div className="menu-section">
            <span className="menu-label">Theme</span>
            <div
              className="theme-switch"
              role="radiogroup"
              aria-label="theme"
              style={{ "--at": THEMES.indexOf(theme) } as CSSProperties}
            >
              <span className="theme-thumb" aria-hidden="true" />
              {THEMES.map((t) => (
                <button key={t} role="radio" aria-checked={theme === t} className={theme === t ? "active" : ""} onClick={() => setTheme(t)}>
                  <span className={`theme-icon ${t}`}>
                    <Icon name={t === "light" ? "sun" : t === "dark" ? "moon" : "monitor"} size={14} />
                  </span>
                  {t[0]!.toUpperCase() + t.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <div className="menu-section">
            {me && (
              <a className="menu-item home-link" href="#/profile" onClick={() => setOpen(false)}>
                <Icon name="user" /> Profile
              </a>
            )}
            {me && BILLING_ENABLED && (
              <a className="menu-item home-link" href="#/billing" onClick={() => setOpen(false)} data-testid="menu-billing">
                <Icon name="card" /> Billing
              </a>
            )}
            {me && org && (
              <a className="menu-item home-link" href="#/people" onClick={() => setOpen(false)}>
                <Icon name="users" /> People and invites
              </a>
            )}
            <a className="menu-item home-link" href="#/install" onClick={() => setOpen(false)}>
              <Icon name="puzzle" /> Get the extension
            </a>
            {onShowTutorial && (
              <button
                className="menu-item"
                onClick={() => {
                  setOpen(false);
                  onShowTutorial();
                }}
              >
                <Icon name="sparkle" /> Show tutorial
              </button>
            )}
            <a className="menu-item home-link" href="#/faq" onClick={() => setOpen(false)}>
              <Icon name="help" /> Help and FAQ
            </a>
            <a className="menu-item home-link" href="#/home" onClick={() => setOpen(false)}>
              <Icon name="home" /> {PRODUCT} home page
            </a>
            <ManageInHomeLink session={api.session} org={org} className="menu-item home-link" />
            {onSwitchWorkspace && (
              <button className="menu-item" onClick={onSwitchWorkspace}>
                Switch workspace
              </button>
            )}
            <button className="menu-item danger-text" onClick={onLogout}>
              <Icon name="logout" /> Log out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The window's whole job, when the extension already said what it wants: one
 * line and the passkey prompt, started at once (the window opens focused). The
 * full sign-in panel only if that fails (no passkey here, a cancelled prompt).
 */
function PasskeyOnly({ title, line, run }: { title: string; line: string; run: () => Promise<void> }) {
  const { api } = useSessionApi();
  const started = useRef(false);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    run().catch(() => setFallback(true));
  }, [run]);
  useEffect(() => {
    if (api.error) setFallback(true);
  }, [api.error]);
  return (
    <section className="card handoff" data-testid="extension-passkey" aria-live="polite">
      <div className="handoff-mark" aria-hidden="true">
        <Icon name="key" size={22} />
      </div>
      <h1>{title}</h1>
      <p className="empty">{line} This window closes by itself.</p>
      {fallback ? (
        <SignInPanel titleId="handoff-panel-title" />
      ) : (
        <button type="button" className="btn primary" onClick={() => void run().catch(() => setFallback(true))} disabled={api.busy}>
          Use passkey
        </button>
      )}
    </section>
  );
}
