import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { BrowserRouter, Link, Navigate, Route, Routes, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { FeedView } from "./FeedView";
import { SettingsView, settingsSection } from "./SettingsView";
import { ChatView } from "./ChatView";
import { TeamView } from "./TeamView";
import { BriefView } from "./BriefView";
import { FeedPicker, FeedSwitcher } from "./FeedPicker";
import { NodeShield, withSignIn } from "@calimero-apps/passkey";
import { InstallAppIconButton } from "@calimero-apps/install";
import { useConnectedApps, type ConnectedApps } from "./ConnectedApps";
import { NewFeedDialog } from "./NewFeedDialog";
import { DemoBackend } from "./demo";
import { useFeed, type Feed } from "./useFeed";
import { useNodeFeed } from "./useNodeFeed";
import { demoPreview, nodePreview, type Preview } from "./preview";
import { closeFeed, useNewFeed, useOpenFeed } from "./newFeed";
import { describeTarget, useSessionApi } from "./session";
import { appHome, appLink, linkNamer } from "./links";
import type { FeedItem } from "./hyperfeedTypes";
import { AGENT_LIVE_MS, carePill, useTheme } from "./theme";
import { useAttention } from "./useAttention";
import { NeedsYou, opensAt, waitingCount } from "./NeedsYou";
import type { NewFeed } from "./feed/NewFeedButton";
import { Login } from "./Login";
import { appPage, askedApp, dropAskedApp } from "./openApp";
import { BrandLockup } from "./brand";
import { AppLauncher } from "./AppLauncher";
import { appKeyForPackage } from "./apps";
import { nodeBasename } from "./served";
import { leavePush } from "./push";
import { forgetVisits } from "./visit";

/**
 * `/`, `/chat` and `/settings` run against your cluster (the local nodes in
 * dev, Calimero Cloud in production): sign in with a passkey, open your feed,
 * and the collector starts watching your other apps. The feed
 * opens on Brief; Lanes and Team are a click away. Settings has a section
 * per path segment (`/settings/agents`), and `/controls` lands on its first.
 */
export function App() {
  return (
    <BrowserRouter basename={nodeBasename()}>
      <Routes>
        <Route path="/" element={<NodeApp page="feed" />} />
        <Route path="/chat/:chain?" element={<NodeApp page="chat" />} />
        <Route path="/settings/:section?" element={<NodeApp page="settings" />} />
        {/* Controls became one section of Settings: old links still land. */}
        <Route path="/controls" element={<Navigate to="/settings/controls" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <NewFeedDialog />
    </BrowserRouter>
  );
}

/**
 * The same screens against `DemoBackend`, the contract's rules kept in memory:
 * Hyperfeed tried with no node at all, on its site (`../../landing`).
 */
export function DemoRoutes() {
  return (
    <Routes>
      <Route path="/" element={<DemoApp page="feed" />} />
      <Route path="/chat/:chain?" element={<DemoApp page="chat" />} />
      <Route path="/settings/:section?" element={<DemoApp page="settings" />} />
      <Route path="*" element={<Navigate to="/demo" replace />} />
    </Routes>
  );
}

type Page = "feed" | "chat" | "settings";

/** Signed in, goes on to the app that sent this tab here; it is named while that happens. One the cluster has not got is forgotten. */
function useAskedApp(session: ReturnType<typeof useSessionApi>["session"], feed: string | null) {
  const [opening, setOpening] = useState(askedApp);
  const signedIn = session.status === "signed-in" ? session : null;
  const { client, target } = signedIn ?? {};
  useEffect(() => {
    if (!client || !target || !opening) return;
    let on = true;
    void appPage(client, target, opening, feed)
      .catch(() => null)
      .then((url) => {
        if (!on) return;
        dropAskedApp();
        if (url) window.location.replace(url);
        else setOpening(null);
      });
    return () => {
      on = false;
    };
  }, [client, target, opening, feed]);
  return opening;
}

interface SignedIn {
  nodeUrl: string | null;
  /** `stopPush` takes this browser off the open feed. */
  logout: (stopPush?: (endpoint: string) => Promise<void>) => void;
}

function NodeApp({ page }: { page: Page }) {
  const { session: current, signOut } = useSessionApi();
  const feedId = useOpenFeed(current);
  const opening = useAskedApp(current, feedId);

  if (current.status === "connecting") {
    return (
      <Shell base="" page={page} feed={null}>
        <div className="empty">Connecting…</div>
      </Shell>
    );
  }
  if (current.status === "unconfigured") {
    return (
      <Shell base="" page={page} feed={null}>
        <pre className="err">{current.message}</pre>
      </Shell>
    );
  }
  if (current.status !== "signed-in") return <Login />;
  if (opening) {
    return (
      <Shell base="" page={page} feed={null}>
        <div className="empty">Opening {opening.name}…</div>
      </Shell>
    );
  }
  const session: SignedIn = { nodeUrl: describeTarget(current.target), logout: (stopPush) => void leavePush(stopPush).then(signOut).then(forgetVisits) };
  if (!feedId) {
    return (
      <Shell base="" page={page} feed={null} session={session}>
        <FeedPicker />
      </Shell>
    );
  }
  // Keyed by feed: switching starts the new feed's screens fresh.
  return <NodeFeedApp key={feedId} page={page} contextId={feedId} session={session} />;
}

function NodeFeedApp({
  page,
  contextId,
  session,
}: {
  page: Page;
  /** The feed: its app instance id. */
  contextId: string;
  session: SignedIn;
}) {
  const node = useNodeFeed(contextId);
  const newFeed = useNewFeed();
  const connected = useConnectedApps(contextId, node.nudge);
  // A feed deleted, or taken away from you, closes: back to picking one.
  const base = useFeed(node.backend, node.nudge, closeFeed);
  const { setLenses } = node;
  useEffect(() => setLenses(base.lenses), [setLenses, base.lenses]);
  // Each chat a task touched, named from the chat ("#launch", "DM with Ronit"), read in its own app.
  const nameLink = useMemo(() => linkNamer(node.hostFor), [node.hostFor]);
  // A person by name, read as a lens reads one: from organization member metadata.
  const { hostFor } = node;
  const namePerson = useCallback(
    (identity: string) => hostFor(contextId)?.name(identity) ?? Promise.resolve(""),
    [hostFor, contextId],
  );
  const feed = useMemo(() => ({ ...base, nameLink, namePerson }), [base, nameLink, namePerson]);
  const [query, setQuery] = useState("");
  const { backend } = node;
  const own = { ...session, logout: () => session.logout((endpoint) => backend?.removePushDevice?.(endpoint) ?? Promise.resolve()) };
  // A row's app, at the row's app instance.
  const { pageOf } = connected ?? {};
  const openLink = useCallback(
    async (item: FeedItem) => {
      const link = appLink(item, pageOf?.(item.app));
      return link && withSignIn(link);
    },
    [pageOf],
  );
  const home = useCallback(
    (app: string) => {
      const page = pageOf?.(app) ?? appHome(app);
      return page && withSignIn(page);
    },
    [pageOf],
  );
  const navigate = useNavigate();
  const launcher = (
    <AppLauncher
      installed={node.installed && [...node.installed, ...(connected?.added ?? []).map((p) => appKeyForPackage(p, ""))]}
      href={home}
      open={connected?.openApp}
      onInstall={connected?.add ? () => navigate("/settings/apps") : undefined}
      addable={(app) => Boolean(connected?.pageOf(app))}
    />
  );
  const watching =
    node.watchError != null
      ? `Not watching other apps: ${node.watchError}`
      : `Watching ${node.watching.length} other app${node.watching.length === 1 ? "" : "s"}`;
  return (
    <Shell
      base=""
      page={page}
      feed={feed}
      session={own}
      status={watching}
      query={query}
      onQuery={setQuery}
      launcher={launcher}
      switcher={<FeedSwitcher current={contextId} />}
    >
      <Screen
        base=""
        page={page}
        feed={feed}
        contextId={contextId}
        query={query}
        preview={nodePreview(node)}
        newFeed={newFeed.ready ? newFeed : undefined}
        openLink={openLink}
        installed={node.installed}
        install={node.install}
        connected={connected}
      />
    </Shell>
  );
}

function DemoApp({ page }: { page: Page }) {
  // One demo per tab: it survives moving between the feed and settings.
  const backend = useMemo(() => demoSingleton(), []);
  const [nudge, setNudge] = useState(0);
  useEffect(() => backend.subscribe(() => setNudge((n) => n + 1)), [backend]);
  const feed = useFeed(backend, nudge);
  const [query, setQuery] = useState("");
  return (
    <Shell
      base="/demo"
      query={query}
      onQuery={setQuery}
      page={page}
      feed={feed}
      status="Demo · nothing leaves this tab"
      launcher={<AppLauncher installed={null} href={appHome} />}
      extra={
        <button type="button" className="ghost small" onClick={() => void backend.simulateAgent()}>
          Simulate agent
        </button>
      }
    >
      <Screen base="/demo" page={page} feed={feed} contextId={null} query={query} preview={DEMO_PREVIEW} />
    </Shell>
  );
}

const DEMO_PREVIEW = demoPreview();

let demo: DemoBackend | null = null;
function demoSingleton(): DemoBackend {
  if (!demo) {
    demo = new DemoBackend();
    // Two agents for Settings → Agents: a private one in a TEE, and a laptop on Claude with your repos.
    const line = (attested: boolean, folders: { path: string; write: boolean }[]) => ({
      serves: "default",
      profile: attested ? "near" : "claude",
      model: attested ? "z-ai/glm-5.3-flash" : "",
      attested,
      folders,
      shell: !attested,
      web: !attested,
    });
    demo.agentReach("mero-bot@agent-td", [line(true, [])]);
    demo.agentReach("mero-bot@laptop", [line(false, [{ path: "~/workspace", write: true }])]);
  }
  return demo;
}

function Screen({
  base,
  page,
  feed,
  contextId,
  query,
  preview,
  newFeed,
  openLink,
  installed = null,
  install = null,
  connected,
}: {
  base: string;
  page: Page;
  feed: Feed;
  contextId: string | null;
  query: string;
  preview: Preview;
  newFeed?: NewFeed;
  openLink?: (item: FeedItem) => Promise<string | null>;
  /** The apps installed on your node; null in the demo. */
  installed?: string[] | null;
  /** Install an app on your node by its package; null in the demo. */
  install?: ((pkg: string) => Promise<void>) | null;
  /** The Hyperfeed apps that send to this feed; absent in the demo. */
  connected?: ConnectedApps;
}) {
  const navigate = useNavigate();
  const { chain = "", section } = useParams();
  const openChat = (c: string) => navigate(c ? `${base}/chat/${encodeURIComponent(c)}` : `${base}/chat`);
  const [view, setView] = useFeedView();
  // The bell opens a row in place: `?open=<chain>`, read once by the feed, in Lanes or Team.
  const [params, setParams] = useSearchParams();
  const focus = page === "feed" ? (params.get("open") ?? "") : "";
  const focused = useCallback(
    () =>
      setParams(
        (p) => {
          p.delete("open");
          return p;
        },
        { replace: true },
      ),
    [setParams],
  );
  if (page === "chat") return <ChatView feed={feed} chain={chain} onOpen={openChat} newFeed={newFeed} />;
  if (page === "settings")
    return (
      <SettingsView
        feed={feed}
        contextId={contextId}
        preview={preview}
        newFeed={newFeed}
        section={settingsSection(section)}
        base={base}
        installed={installed}
        install={install}
        connected={connected}
      />
    );
  return (
    <>
      <div className="view-switch" role="group" aria-label="How the feed is laid out">
        {(
          [
            ["brief", "Brief"],
            ["lanes", "Lanes"],
            ["team", "Team"],
          ] as const
        ).map(([v, label]) => (
          <button key={v} type="button" className={view === v ? "on" : ""} aria-pressed={view === v} onClick={() => setView(v)}>
            {label}
          </button>
        ))}
      </div>
      {view === "brief" ? (
        <BriefView feed={feed} query={query} onChat={openChat} openLink={openLink} feedKey={contextId ?? ""} focus={focus} onFocused={focused} />
      ) : view === "team" ? (
        <TeamView feed={feed} query={query} onChat={openChat} focus={focus} onFocused={focused} />
      ) : (
        <FeedView feed={feed} query={query} newFeed={newFeed} onChat={openChat} openLink={openLink} focus={focus} onFocused={focused} />
      )}
    </>
  );
}

type FeedLayout = "brief" | "lanes" | "team";
const VIEW_KEY = "hyperfeed:view";
const LAYOUTS: readonly FeedLayout[] = ["brief", "lanes", "team"];
const layoutOf = (v: string | null): FeedLayout | null => (LAYOUTS.includes(v as FeedLayout) ? (v as FeedLayout) : null);

/**
 * Brief, Lanes or Team, remembered in this browser. `?view=lanes` picks one
 * from a link. Brief until you pick another.
 */
function useFeedView(): [FeedLayout, (v: FeedLayout) => void] {
  const [view, setView] = useState<FeedLayout>(() => {
    const linked = layoutOf(new URLSearchParams(window.location.search).get("view"));
    if (linked) return linked;
    try {
      return layoutOf(localStorage.getItem(VIEW_KEY)) ?? "brief";
    } catch {
      return "brief";
    }
  });
  const pick = useCallback((v: FeedLayout) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // Private mode: it holds for this visit.
    }
  }, []);
  return [view, pick];
}

function Shell({
  base,
  page,
  feed,
  session,
  status,
  extra,
  launcher,
  query,
  onQuery,
  switcher,
  children,
}: {
  base: string;
  page: Page;
  feed: Feed | null;
  session?: { nodeUrl: string | null; logout: () => void };
  status?: string;
  extra?: ReactNode;
  /** The apps grid, beside the bell. */
  launcher?: ReactNode;
  query?: string;
  onQuery?: (q: string) => void;
  /** The feed switcher, beside the brand, when a feed on your node is open. */
  switcher?: ReactNode;
  children: ReactNode;
}) {
  const paused = feed?.settings?.paused ?? false;
  const [theme, toggleTheme] = useTheme();
  const agent = feed?.settings?.agents?.find((a) => Date.now() - a.seen_at < AGENT_LIVE_MS);
  const care = carePill(paused, agent ? `${agent.name}${status ? ` · ${status}` : ""}` : "", feed?.ai);
  const waiting = waitingCount(feed);
  const attention = useAttention(feed?.page ?? null, base, waiting);
  const [needsOpen, setNeedsOpen] = useState(false);
  const closeNeeds = useCallback(() => setNeedsOpen(false), []);
  const navigate = useNavigate();
  return (
    <div className="shell">
      <header className="topbar">
        <Link to={base || "/"} className="brand">
          <BrandLockup size={24} />
        </Link>
        {switcher}
        {feed && (
          <nav className="topnav" aria-label="Pages">
            {(
              [
                ["feed", "Feed", base || "/"],
                ["chat", "Chat", `${base}/chat`],
                ["settings", "Settings", `${base}/settings`],
              ] as const
            ).map(([p, label, to]) => (
              <Link key={p} className={p === page ? "on" : ""} to={to} aria-current={p === page ? "page" : undefined}>
                {label}
              </Link>
            ))}
          </nav>
        )}
        {feed && onQuery && page === "feed" && (
          <div className="search">
            <label htmlFor="hf-search" className="sr-only">
              Search the feed
            </label>
            <input
              id="hf-search"
              type="search"
              placeholder="Search…"
              value={query ?? ""}
              onChange={(e) => onQuery(e.target.value)}
            />
          </div>
        )}
        <div className="topbar-end">
          <NodeShield compactBelow={1500} />
          {feed?.settings && (
            <span
              className={`pill ${care.tone}`}
              title={care.title}
            >
              {care.label}
            </span>
          )}
          {feed?.settings && (
            <button type="button" className="ghost small" disabled={feed.busy} onClick={() => void feed.setPaused(!paused)}>
              {paused ? "Resume" : "Pause"}
            </button>
          )}
          {extra}
          {feed && launcher}
          {feed && (
            <div className="needs-wrap">
              <button
                type="button"
                className={`icon-button needs-bell ${waiting > 0 ? "on" : ""}`}
                aria-expanded={needsOpen}
                aria-haspopup="dialog"
                aria-label={waiting > 0 ? `Needs you: ${waiting}` : "Needs you: nothing"}
                title={waiting > 0 ? `${waiting} waiting for you` : "Nothing waits for you"}
                onClick={() => setNeedsOpen((o) => !o)}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill={waiting > 0 ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                  <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                </svg>
                {waiting > 0 && <span className="needs-count">{waiting > 99 ? "99+" : waiting}</span>}
              </button>
              {needsOpen && (
                <NeedsYou
                  feed={feed}
                  attention={attention}
                  onClose={closeNeeds}
                  onSettings={(section) => {
                    setNeedsOpen(false);
                    navigate(`${base}/settings/${section}`);
                  }}
                  onOpen={(item) => {
                    setNeedsOpen(false);
                    navigate(opensAt(base, item));
                  }}
                />
              )}
            </div>
          )}
          <InstallAppIconButton className="icon-button" size={16} />
          <button type="button" className="icon-button" aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"} onClick={toggleTheme}>
            {theme === "dark" ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
              </svg>
            )}
          </button>
          {session && (
            <button type="button" className="ghost small" title={session.nodeUrl ?? ""} onClick={() => session.logout()}>
              Log out
            </button>
          )}
        </div>
      </header>
      <div className="page">{children}</div>
    </div>
  );
}
