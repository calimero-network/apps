import { SignInOnce } from "./SignInOnce";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CONNECT_HASH,
  appOrigins,
  describeError,
  devOrigins,
  findPage,
  offerFeed,
  otherOrgs,
  type OtherOrg,
} from "@calimero-apps/connect";
import { ConnectExistingOrg } from "@calimero-apps/passkey";
import { Badge } from "./FeedView";
import { addApps, addedApps } from "./addApps";
import { appLook, HYPERFEED_APPS, OPENS_AT } from "./apps";
import { CONNECTABLE } from "./connected";
import { createFeed } from "./feeds";
import { openToOthers } from "./feedOffer";
import { HyperfeedClient, type ConnectionView } from "./generated/client";
import { feedSource, openFeed, signedIn } from "./newFeed";
import { useSessionApi } from "./session";

/** What Settings → Connected apps shows and does; see {@link useConnectedApps}. */
export interface ConnectedApps {
  /** The feed's organization by name, `""` until read or when it has none. */
  org: string;
  /** Null until read. */
  connections: ConnectionView[] | null;
  /** Where each app's page is, by package; an app missing here is not on this cluster. */
  pages: Record<string, string>;
  /** The same by app key, `null` for an app that is not on this cluster. */
  pageOf: (app: string) => string | null;
  /** The apps you turned off, by app key: they stay so until you connect them. */
  off: readonly string[];
  /**
   * Opens one of Hyperfeed's apps, which connects itself to this feed unless you
   * turned it off; `false` for an app that is not here, and in a feed others
   * read, where an app connects only once you say so ({@link connect}). Called
   * from a click: a browser opens windows only then. One that sends no feed
   * anything (Support) only opens.
   */
  openApp: (app: string) => boolean;
  /** Connects an app you turned off, or one to a feed others read, by opening it. */
  connect: (app: string) => void;
  /** The app being connected. */
  connecting: string | null;
  disconnect: (app: string) => Promise<void>;
  /** The packages the feed's organization has, as far as Hyperfeed can tell ({@link addedApps}). */
  added: readonly string[];
  /** Adds packages to the feed's organization, answering why it could not; absent while it can hold no others. */
  add?: (packages: string[]) => Promise<string | null>;
  /** Everyone in the feed's organization can read it, so no one else may join: a feed made by an earlier Hyperfeed. */
  open: boolean;
  /** Your organizations with no feed of yours. */
  otherOrgs: () => Promise<OtherOrg[]>;
  /** Makes a feed there, only yours, and opens it. */
  addFeed: (org: OtherOrg) => Promise<void>;
  error: string | null;
}

/** The launcher's names for two of them, as a feed files them. */
const connectKey = (key: string) => (key === "issues" ? "issue-tracker" : key === "docs" ? "drive-docs" : key);

/** The apps connected to the feed `appId`; `nudge` says when it changed. */
export function useConnectedApps(appId: string, nudge: number): ConnectedApps | undefined {
  const { session } = useSessionApi();
  const live = signedIn(session);
  const client = live?.client ?? null;
  const target = live?.target ?? null;
  const account = live?.accountId ?? null;
  const feed = useMemo(() => (client ? new HyperfeedClient(client, appId) : null), [client, appId]);
  const [connections, setConnections] = useState<ConnectionView[] | null>(null);
  const [off, setOff] = useState<string[]>([]);
  const [place, setPlace] = useState<{ org: string; orgName: string; name: string; open: boolean } | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [pages, setPages] = useState<Record<string, string>>({});
  const [connecting, setConnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const offering = useRef<AbortController | null>(null);

  useEffect(() => {
    let on = true;
    void (async () => {
      if (!feed) return;
      // A feed on an older release has no list of them, and connects nothing by itself.
      const [all, turnedOff] = await Promise.all([feed.connections(), feed.appsTurnedOff().catch(() => [])]);
      if (!on) return;
      setConnections(all);
      setOff(turnedOff);
    })().catch(
      (e: unknown) => on && setError(describeError(e)),
    );
    return () => {
      on = false;
    };
  }, [feed, nudge]);

  useEffect(() => {
    if (!client) return;
    let on = true;
    void (async () => {
      const app = await client.apps.get({ app: appId });
      const org = app.org ?? "";
      const meta = (app.metadata ?? null) as { name?: unknown } | null;
      const name = (typeof meta?.name === "string" && meta.name) || app.name || "";
      const orgName = org ? await client.orgs.get({ org }).then((o) => o.name, () => "") : "";
      const open = openToOthers(app);
      if (on) {
        setPlace({ org, orgName, name, open });
        setAdded(addedApps(org));
      }
    })().catch((e: unknown) => on && setError(describeError(e)));
    return () => {
      on = false;
    };
  }, [client, appId]);

  // Where each app is served beside this page. Known before the click, which must open the window itself.
  useEffect(() => {
    if (!client) return;
    let on = true;
    const dev = devOrigins(import.meta.env.VITE_CALIMERO_APP_ORIGINS);
    void Promise.all(
      HYPERFEED_APPS.map(async ({ package: pkg }): Promise<[string, string | null]> => [pkg, await findPage(client, target, pkg, dev)]),
    ).then((all) => on && setPages(Object.fromEntries(all.filter((p): p is [string, string] => p[1] !== null))));
    return () => {
      on = false;
    };
  }, [client, target]);

  useEffect(() => () => offering.current?.abort(), []);

  /** Opens `app`'s page and tells it which feed is yours: `codeOf` says with what code, `null` for not at all. */
  const openWith = useCallback(
    (app: string, codeOf: (feed: HyperfeedClient) => Promise<string | null>, onDone?: () => void) => {
      const pkg = CONNECTABLE.find((c) => c.app === app)?.package;
      const url = pkg && pages[pkg];
      if (!pkg || !url || !feed || !place || !account) return false;
      const page = window.open(url + CONNECT_HASH, "_blank");
      if (!page) {
        setError(`Your browser blocked ${appLook(app).name}'s page. Allow windows from Hyperfeed and try again.`);
        return true;
      }
      setError(null);
      offering.current ??= new AbortController();
      const { signal } = offering.current;
      const origins = appOrigins(pkg, window.location.href, target, devOrigins(import.meta.env.VITE_CALIMERO_APP_ORIGINS));
      codeOf(feed).then(
        (code) => {
          if (code === null || signal.aborted) return;
          offerFeed(page, origins, { feed: appId, code, org: place.org, account }, () => onDone?.(), signal);
        },
        (e: unknown) => {
          onDone?.();
          setError(describeError(e));
        },
      );
      return true;
    },
    [account, appId, feed, pages, place, target],
  );

  const connect = useCallback(
    (app: string) => {
      if (openWith(app, (f) => f.connectCode({ appKey: app }), () => setConnecting(null))) setConnecting(app);
    },
    [openWith],
  );
  const pageOf = useCallback(
    (key: string) => {
      const pkg = HYPERFEED_APPS.find((a) => a.app === connectKey(key))?.package;
      const page = pkg && pages[pkg];
      return page ? new URL(OPENS_AT[key] ?? "", page).href : null;
    },
    [pages],
  );
  const openApp = useCallback(
    (key: string) => {
      const app = connectKey(key);
      if (!CONNECTABLE.some((c) => c.app === app)) {
        const url = pageOf(key);
        if (url) window.open(url, "_blank", "noopener,noreferrer");
        return url !== null;
      }
      if (place?.open) return false;
      return openWith(app, (f) => f.autoConnectCode({ appKey: app }));
    },
    [openWith, pageOf, place],
  );

  const disconnect = useCallback(
    async (app: string) => {
      if (!feed) return;
      setError(null);
      try {
        // A hundred at a time, the most one call may tell.
        while ((await feed.disconnectApp({ appKey: app })) > 0);
        setConnections(await feed.connections());
        setOff(await feed.appsTurnedOff().catch(() => []));
      } catch (e) {
        setError(describeError(e));
      }
    },
    [feed],
  );

  const add = useCallback(
    async (packages: string[]) => {
      if (!client || !place) return null;
      try {
        if (await addApps(client, place.org, packages)) setAdded(addedApps(place.org));
        return null;
      } catch (e) {
        return describeError(e);
      }
    },
    [client, place],
  );

  const loadOrgs = useCallback(async () => (client ? otherOrgs(client, feedSource()) : []), [client]);
  const addFeed = useCallback(
    async (org: OtherOrg) => {
      if (client) openFeed(await createFeed(client, feedSource(), place?.name || "My feed", org.orgId));
    },
    [client, place],
  );

  if (!client) return undefined;
  const has = [...added, ...CONNECTABLE.filter((c) => connections?.some((x) => x.app === c.app)).map((c) => c.package)];
  const open = place?.open ?? false;
  return { ...(place?.org && !open ? { add } : {}), added: has, open, pageOf, org: place?.orgName ?? "", connections, off, pages, openApp, connect, connecting, disconnect, otherOrgs: loadOrgs, addFeed, error };
}

/** The apps this cluster has that the feed's organization does not: pick some, approve once. */
function AddApps({ apps }: { apps: ConnectedApps }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const more = HYPERFEED_APPS.filter((c) => apps.pages[c.package] && !apps.added.includes(c.package));
  const chosen = picked.filter((p) => more.some((c) => c.package === p));
  if (more.length === 0) return null;
  return (
    <section className="panel wide" aria-labelledby="h-add-apps">
      <h2 id="h-add-apps">Add apps</h2>
      <p className="muted">
        {apps.open
          ? "Everyone in this feed's organization can read it, so other apps can't join it here. Make a new feed, which only you can open, and add apps there."
          : `Pick the apps you want in ${apps.org || "your organization"}. You approve them once, with your passkey.`}
      </p>
      {apps.add && (
        <>
          <ul className="add-apps">
            {more.map(({ app, package: pkg }) => (
              <li key={pkg}>
                <label>
                  <input
                    type="checkbox"
                    checked={chosen.includes(pkg)}
                    disabled={busy}
                    onChange={(e) => setPicked(e.target.checked ? [...chosen, pkg] : chosen.filter((p) => p !== pkg))}
                  />
                  <Badge app={app} size="sm" />
                  {appLook(app).name}
                </label>
              </li>
            ))}
          </ul>
          {failed && (
            <div className="error" role="alert">
              {failed}
            </div>
          )}
          <button
            type="button"
            className="primary small add-apps-go"
            disabled={busy || chosen.length === 0}
            onClick={() => {
              setBusy(true);
              setFailed(null);
              void apps.add!(chosen)
                .then(setFailed)
                .finally(() => setBusy(false));
            }}
          >
            {busy ? "Waiting for your approval…" : chosen.length > 1 ? `Add ${chosen.length} apps` : "Add app"}
          </button>
        </>
      )}
    </section>
  );
}

/** Settings → Connected apps: which apps send this feed what needs you. */
export function ConnectedAppsSection({ apps }: { apps: ConnectedApps }) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="controls">
      <SignInOnce />
      <AddApps apps={apps} />
      <section className="panel wide" aria-labelledby="h-connected">
        <h2 id="h-connected">Connected apps</h2>
        <p className="muted">
          {apps.open
            ? "Others can read this feed, so an app connects to it only when you say so."
            : "An app connects by itself the first time you open it from Hyperfeed."}{" "}
          From then on what needs you in it also comes
          here, with its page closed too, and you answer it from the feed. The first time you answer in a channel or board, you
          allow it with your passkey.
        </p>
        {apps.error && (
          <div className="error" role="alert">
            <span>{apps.error}</span>
          </div>
        )}
        <ul className="connected">
          {CONNECTABLE.map(({ app, package: pkg, sends, place }) => {
            const mine = (apps.connections ?? []).filter((c) => c.app === app);
            const name = appLook(app).name;
            const isOff = apps.off.includes(app);
            const names = mine.map((c) => c.name || "Unnamed").sort((a, b) => a.localeCompare(b));
            return (
              <li key={app} data-testid={`connected-${app}`}>
                <Badge app={app} size="sm" />
                <div className="connected-text">
                  {apps.pages[pkg] ? (
                    <a className="connected-link" href={apps.pages[pkg]} target="_blank" rel="noopener noreferrer" title={`Open ${name} in a new tab`} onClick={(e) => apps.openApp(app) && e.preventDefault()}>
                      {name}
                    </a>
                  ) : (
                    <strong>{name}</strong>
                  )}
                  <span className="muted">
                    {mine.length > 0
                      ? `${mine.length} ${place}${mine.length === 1 ? "" : "s"}: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}`
                      : apps.connecting === app
                        ? `Connecting in the ${name} tab that just opened…`
                        : !apps.pages[pkg]
                          ? "Not on this cluster"
                          : sharing === app
                            ? `Everyone who can open this feed will read what ${name} sends to it, private messages too.`
                            : isOff
                            ? `Turned off for this feed. Nothing in ${name} reaches it.`
                            : sends}
                  </span>
                </div>
                {confirming === app ? (
                  <div className="row">
                    <button
                      type="button"
                      className="danger small"
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        void apps.disconnect(app).finally(() => {
                          setBusy(false);
                          setConfirming(null);
                        });
                      }}
                    >
                      {busy ? "Turning off…" : `Turn off ${name}`}
                    </button>
                    <button type="button" className="ghost small" disabled={busy} onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                  </div>
                ) : sharing === app ? (
                  <div className="row">
                    <button
                      type="button"
                      className="primary small"
                      onClick={() => {
                        setSharing(null);
                        apps.connect(app);
                      }}
                    >
                      Connect {name}
                    </button>
                    <button type="button" className="ghost small" onClick={() => setSharing(null)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="row">
                    {mine.length > 0 && (
                      <button type="button" className="ghost small" onClick={() => setConfirming(app)}>
                        Turn off
                      </button>
                    )}
                    {mine.length === 0 && (
                      <button
                        type="button"
                        className={isOff ? "ghost small" : "primary small"}
                        disabled={!apps.pages[pkg] || apps.connections === null}
                        title={`Opens ${name} in a new tab`}
                        onClick={() => (apps.open ? setSharing(app) : isOff ? apps.connect(app) : apps.openApp(app))}
                      >
                        {isOff ? "Turn on" : apps.open ? "Connect" : "Open"}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      <div className="side">
        <section className="panel" aria-labelledby="h-org">
          <h2 id="h-org">Where this feed is</h2>
          <p className="muted">
            {apps.org ? (
              <>
                This feed is in <strong>{apps.org}</strong>. Only apps in the same organization can send to it.
              </>
            ) : (
              "Only apps in the same organization can send to a feed."
            )}{" "}
            To connect the apps your team uses, add a feed to your team&apos;s organization. Only you can open it.
          </p>
          <ConnectExistingOrg
            appName="a feed"
            label="Add a feed to another organization"
            load={apps.otherOrgs}
            onConnect={apps.addFeed}
          />
        </section>
      </div>
    </div>
  );
}
