import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  FEED_KEPT_EVENT,
  FEED_PACKAGE,
  appOrigins,
  askForFeed,
  currentFeed,
  describeError,
  devOrigins,
  disconnectAll,
  dropFeedConnect,
  feedConnectPending,
  forgetFeed,
  keepFeed,
  syncFeed,
  type ClientRoutes,
  type FeedMethods,
  type FeedSource,
  type Target,
} from "@calimero-apps/connect";

type FeedClient = ClientRoutes<{ apps: "get" }> & { readonly session?: { accountId: string } | undefined };

export interface FeedApp {
  client: FeedClient;
  /** What of it the person has in an organization. */
  sources: (org: string) => Promise<readonly FeedSource[]>;
  methods: FeedMethods;
}

export interface FeedConnectProps extends FeedApp {
  target: Target | null;
  /** `import.meta.env`: a development page finds Hyperfeed in `VITE_CALIMERO_APP_ORIGINS`. */
  env?: object;
}

/**
 * Connects the app to the person's Hyperfeed feed, in a tab Hyperfeed opened
 * (`captureFeedConnect`) and once they are signed in: asks that page for their
 * feed, keeps it for {@link useFeedSync}, and connects what they have in its
 * organization now. It asks nothing of the person and shows nothing: only they
 * can open the feed, and they turn an app off in Hyperfeed or in its settings.
 */
export function FeedConnect({ client, target, sources, methods, env }: FeedConnectProps): null {
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || !feedConnectPending()) return;
    asked.current = true;
    void (async () => {
      const dev = devOrigins((env as { VITE_CALIMERO_APP_ORIGINS?: unknown } | undefined)?.VITE_CALIMERO_APP_ORIGINS);
      const got = await askForFeed(window.opener as Window | null, appOrigins(FEED_PACKAGE, window.location.href, target, dev));
      dropFeedConnect();
      if (!got || got.offer.account !== client.session?.accountId) return;
      const { offer } = got;
      keepFeed(offer);
      const { org, account } = offer;
      got.done(await syncFeed(client, methods, await sources(org), { org, account }).catch(() => 0));
    })();
  }, [client, env, methods, sources, target]);
  return null;
}

/**
 * What a tab another app's page opened shows while nobody is signed in: why it
 * is open, and the app's own sign-in (`children`), in place of the front page.
 */
export function ConnectSignIn({
  title,
  text,
  onNotNow,
  children,
}: {
  title: string;
  text: string;
  onNotNow: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <main className="cp-consent cp-consent--page" data-testid="feed-connect-signin" aria-labelledby={titleId}>
      <div className="cp-consent__card">
        <h1 id={titleId} className="cp-consent__title">
          {title}
        </h1>
        <p className="cp-consent__text">{text}</p>
        <div className="cp-consent__signin">{children}</div>
        <div className="cp-consent__actions">
          <button type="button" className="cp-consent__secondary" onClick={onNotNow}>
            Not now
          </button>
        </div>
      </div>
    </main>
  );
}

/** How often a tab the person comes back to looks for what they got since. */
const AGAIN_MS = 60_000;

/**
 * Keeps an organization's instances connected to the person's feed (`syncFeed`):
 * when it is opened, when Hyperfeed names the feed, and, for a channel or board
 * made since, when they come back to the tab.
 */
export function useFeedSync(app: FeedApp | null, org: string | null): void {
  useEffect(() => {
    if (!app || !org) return;
    const done = new Set<string>();
    let live = true;
    let last = 0;
    const sync = async (all: boolean) => {
      last = Date.now();
      try {
        const sources = await app.sources(org);
        if (!live || (!all && sources.every((s) => done.has(s.appId)))) return;
        await syncFeed(app.client, app.methods, sources, { org, account: app.client.session?.accountId });
        sources.forEach((s) => done.add(s.appId));
      } catch {
        // The next visit tries again; alerts already connected keep arriving.
      }
    };
    const kept = () => void sync(true);
    const back = () => document.visibilityState === "visible" && Date.now() - last >= AGAIN_MS && void sync(false);
    kept();
    window.addEventListener(FEED_KEPT_EVENT, kept);
    document.addEventListener("visibilitychange", back);
    return () => {
      live = false;
      window.removeEventListener(FEED_KEPT_EVENT, kept);
      document.removeEventListener("visibilitychange", back);
    };
  }, [app, org]);
}

export interface FeedSettingProps extends Pick<FeedApp, "sources" | "methods"> {
  /** "Hyperfeed Chat". */
  appName: string;
  org: string | null;
  className?: string;
}

/**
 * For the app's settings: says that alerts also go to the person's feed, and
 * turns it off, which holds until they connect the app again in Hyperfeed.
 * Nothing where no feed is connected.
 */
export function FeedSetting({ appName, sources, methods, org, className }: FeedSettingProps) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!org) return;
    let live = true;
    void sources(org)
      .then((all) => currentFeed(methods, all))
      .then((link) => live && setOn(link !== null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [org, sources, methods]);
  if (!on || !org) return null;
  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await disconnectAll(methods, await sources(org));
      forgetFeed(org);
      setOn(false);
    } catch (e) {
      setError(`Not everything was turned off. Try again. ${describeError(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={className ?? "cp-feed-setting"} data-testid="feed-setting">
      <span>
        <strong>Hyperfeed</strong>
        <br />
        What needs you in {appName} is also sent to your feed.
        {error && <span role="alert"> {error}</span>}
      </span>
      <button type="button" className="cp-feed-setting__stop" disabled={busy} onClick={() => void stop()}>
        {busy ? "Turning off…" : "Turn off"}
      </button>
    </div>
  );
}
