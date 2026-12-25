import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  FEED_PACKAGE,
  appOrigins,
  askForFeed,
  connectAll,
  currentFeed,
  describeError,
  devOrigins,
  disconnectAll,
  dropFeedConnect,
  feedConnectPending,
  syncFeed,
  type AskedFeed,
  type ClientRoutes,
  type FeedMethods,
  type FeedSource,
  type Target,
} from "@calimero-apps/connect";

export interface FeedConnectApp {
  client: ClientRoutes<{ apps: "get" }>;
  target: Target | null;
  /** "Hyperfeed Chat". */
  appName: string;
  /** What the app has one instance of per place: `["channel", "channels"]`. */
  noun: readonly [string, string];
  /** What of it the person has in an organization. */
  sources: (org: string) => Promise<readonly FeedSource[]>;
  methods: FeedMethods;
}

export interface FeedConnectProps extends FeedConnectApp {
  /** `import.meta.env`: a development page finds Hyperfeed in `VITE_CALIMERO_APP_ORIGINS`. */
  env?: object;
}

type Step =
  | { at: "asking" }
  | { at: "nobody" }
  | { at: "confirm"; asked: AskedFeed; sources: readonly FeedSource[]; error?: string }
  | { at: "connecting"; asked: AskedFeed; sources: readonly FeedSource[] }
  | { at: "done"; connected: number; missed: string | null };

/** "3 channels", "1 channel". */
const count = (n: number, [one, many]: FeedConnectApp["noun"]) => `${n} ${n === 1 ? one : many}`;

/**
 * The app's half of connecting it to the person's Hyperfeed feed: shown once
 * they are signed in, in a tab the feed's page opened (`captureFeedConnect`).
 * It asks that page for the feed, says what will be sent where, and connects
 * every channel or board they have in the feed's organization. Nothing at all
 * in any other tab.
 */
export function FeedConnect(props: FeedConnectProps) {
  const [open, setOpen] = useState(() => feedConnectPending());
  if (!open) return null;
  return (
    <FeedConnectDialog
      {...props}
      onClose={() => {
        dropFeedConnect();
        setOpen(false);
      }}
    />
  );
}

/** Whether this tab was opened to connect a feed, for a page nobody is signed in to yet, and what "Not now" does. */
export function useFeedConnectPending(): [boolean, () => void] {
  const [pending, setPending] = useState(() => feedConnectPending());
  const dismiss = useCallback(() => {
    dropFeedConnect();
    setPending(false);
  }, []);
  return [pending, dismiss];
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

/** {@link ConnectSignIn} for a tab Hyperfeed opened. */
export function FeedConnectSignIn({ appName, onNotNow, children }: { appName: string; onNotNow: () => void; children: ReactNode }) {
  return (
    <ConnectSignIn
      title={`Connect ${appName} to Hyperfeed`}
      text={`Sign in to ${appName} first. Then you see what it will send to your feed, and confirm.`}
      onNotNow={onNotNow}
    >
      {children}
    </ConnectSignIn>
  );
}

function FeedConnectDialog({ client, target, appName, noun, sources, methods, env, onClose }: FeedConnectProps & { onClose: () => void }) {
  const titleId = useId();
  const [step, setStep] = useState<Step>({ at: "asking" });
  const card = useRef<HTMLDivElement>(null);
  // Asked once for this dialog, whatever its props do.
  const asked = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const ask = useCallback(async () => {
    setStep({ at: "asking" });
    const origins = appOrigins(FEED_PACKAGE, window.location.href, target, devOrigins((env as { VITE_CALIMERO_APP_ORIGINS?: unknown } | undefined)?.VITE_CALIMERO_APP_ORIGINS));
    const got = await askForFeed(window.opener as Window | null, origins);
    if (!live.current) return;
    if (!got) return setStep({ at: "nobody" });
    try {
      const found = await sources(got.offer.org);
      if (live.current) setStep({ at: "confirm", asked: got, sources: found });
    } catch (e) {
      if (live.current) setStep({ at: "confirm", asked: got, sources: [], error: describeError(e) });
    }
  }, [env, sources, target]);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void ask();
  }, [ask]);

  useEffect(() => {
    card.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const connect = async (a: AskedFeed, all: readonly FeedSource[]) => {
    setStep({ at: "connecting", asked: a, sources: all });
    const { connected, error } = await connectAll(client, methods, all, a.offer);
    if (connected > 0) a.done(connected);
    if (!live.current) return;
    if (connected === 0) setStep({ at: "confirm", asked: a, sources: all, error: describeError(error) });
    else setStep({ at: "done", connected, missed: error ? describeError(error) : null });
  };

  const [, many] = noun;
  const nothing = step.at === "confirm" && step.sources.length === 0;
  const feedName = step.at === "confirm" || step.at === "connecting" ? step.asked.offer.name : "";
  return (
    <div className="cp-consent" data-testid="feed-connect">
      <div ref={card} className="cp-consent__card" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <h2 id={titleId} className="cp-consent__title">
          {step.at === "done" ? "Connected to Hyperfeed" : `Connect ${appName} to Hyperfeed`}
        </h2>
        {step.at === "asking" && <p className="cp-consent__text">Asking Hyperfeed for your feed…</p>}
        {step.at === "nobody" && (
          <p className="cp-consent__text" role="alert">
            Hyperfeed did not answer. Keep its page open, and choose Connect there again.
          </p>
        )}
        {(step.at === "confirm" || step.at === "connecting") &&
          (nothing ? (
            <p className="cp-consent__text">
              {step.at === "confirm" && step.error
                ? null
                : `You have no ${many} in the organization this feed is in. Add a feed to the organization you use ${appName} in, then connect again.`}
            </p>
          ) : (
            <p className="cp-consent__text">
              What needs you in your {count(step.sources.length, noun)} will also be sent to{" "}
              {feedName ? <strong>{feedName}</strong> : "your feed"}, with this page closed too. Only you can open that feed. You
              can disconnect it here or in Hyperfeed.
            </p>
          ))}
        {step.at === "done" && (
          <p className="cp-consent__text">
            {count(step.connected, noun)} connected. New {many} join when you open {appName}.
          </p>
        )}
        {step.at === "done" && step.missed && (
          <p className="cp-connect__error" role="alert">
            Some {many} could not be connected: {step.missed}
          </p>
        )}
        {step.at === "confirm" && step.error && (
          <p className="cp-connect__error" role="alert">
            {step.error}
          </p>
        )}
        <div className="cp-consent__actions">
          {step.at !== "done" && (
            <button type="button" className="cp-consent__secondary" onClick={onClose} disabled={step.at === "connecting"}>
              Not now
            </button>
          )}
          {(step.at === "confirm" || step.at === "connecting") && !nothing && (
            <button
              type="button"
              className="cp-consent__primary"
              data-testid="feed-connect-confirm"
              disabled={step.at === "connecting"}
              onClick={() => void connect(step.asked, step.sources)}
            >
              {step.at === "connecting" ? "Connecting…" : "Connect"}
            </button>
          )}
          {step.at === "done" && (
            <>
              <button type="button" className="cp-consent__secondary" onClick={onClose}>
                Stay in {appName}
              </button>
              <button
                type="button"
                className="cp-consent__primary"
                data-testid="feed-connect-done"
                onClick={() => {
                  onClose();
                  // Hyperfeed opened this tab, so the browser lets it close itself, onto the page that opened it.
                  window.close();
                }}
              >
                Back to Hyperfeed
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Once per organization opened: connects what is new there and renews what is about to lapse (`syncFeed`). */
export function useFeedSync(app: Pick<FeedConnectApp, "client" | "sources" | "methods"> | null, org: string | null): void {
  const synced = useRef(new Set<string>());
  useEffect(() => {
    if (!app || !org || synced.current.has(org) || feedConnectPending()) return;
    synced.current.add(org);
    void (async () => {
      try {
        await syncFeed(app.client, app.methods, await app.sources(org));
      } catch {
        // The next visit tries again; alerts already connected keep arriving.
        synced.current.delete(org);
      }
    })();
  }, [app, org]);
}

export interface FeedSettingProps extends Pick<FeedConnectApp, "appName" | "sources" | "methods"> {
  org: string | null;
  className?: string;
}

/**
 * For the app's settings: says that alerts also go to the person's feed, and
 * disconnects it. Nothing where no feed is connected: connecting starts in
 * Hyperfeed.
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
      setOn(false);
    } catch (e) {
      setError(`Not everything was disconnected. Try again. ${describeError(e)}`);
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
        {busy ? "Disconnecting…" : "Disconnect"}
      </button>
    </div>
  );
}
