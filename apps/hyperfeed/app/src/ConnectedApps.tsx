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
  type FeedOffer,
  type OtherOrg,
} from "@calimero-apps/connect";
import { ConnectExistingOrg } from "@calimero-apps/passkey";
import { Badge } from "./FeedView";
import { addApps, addedApps } from "./addApps";
import { appLook } from "./apps";
import { CONNECTABLE } from "./connected";
import { createFeed } from "./feeds";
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
  /** Opens an app's page to connect it. Called from a click: a browser opens windows only then. */
  connect: (app: string, pkg: string) => void;
  /** The app whose page was just opened. */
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

/** The apps connected to the feed `appId`; `nudge` says when it changed. */
export function useConnectedApps(appId: string, nudge: number): ConnectedApps | undefined {
  const { session } = useSessionApi();
  const live = signedIn(session);
  const client = live?.client ?? null;
  const target = live?.target ?? null;
  const feed = useMemo(() => (client ? new HyperfeedClient(client, appId) : null), [client, appId]);
  const [connections, setConnections] = useState<ConnectionView[] | null>(null);
  const [place, setPlace] = useState<{ org: string; orgName: string; name: string; open: boolean } | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [pages, setPages] = useState<Record<string, string>>({});
  const [connecting, setConnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const offering = useRef<AbortController | null>(null);

  useEffect(() => {
    let on = true;
    feed?.connections().then(
      (all) => on && setConnections(all),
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
      const open = app.grants.some((g) => g.kind === "org");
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
      CONNECTABLE.map(async ({ package: pkg }): Promise<[string, string | null]> => [pkg, await findPage(client, target, pkg, dev)]),
    ).then((all) => on && setPages(Object.fromEntries(all.filter((p): p is [string, string] => p[1] !== null))));
    return () => {
      on = false;
    };
  }, [client, target]);

  useEffect(() => () => offering.current?.abort(), []);

  const connect = useCallback(
    (app: string, pkg: string) => {
      const url = pages[pkg];
      if (!url || !feed || !place) return;
      offering.current?.abort();
      const stop = (offering.current = new AbortController());
      setError(null);
      const page = window.open(url + CONNECT_HASH, "_blank");
      if (!page) {
        setError(`Your browser blocked ${appLook(app).name}'s page. Allow windows from Hyperfeed and try again.`);
        return;
      }
      setConnecting(app);
      const origins = appOrigins(pkg, window.location.href, target, devOrigins(import.meta.env.VITE_CALIMERO_APP_ORIGINS));
      feed.connectCode({ appKey: app }).then(
        (code) => {
          if (stop.signal.aborted) return;
          const offer: FeedOffer = { feed: appId, code, org: place.org, name: place.name };
          offerFeed(page, origins, offer, () => setConnecting(null), stop.signal);
        },
        (e: unknown) => {
          setConnecting(null);
          setError(describeError(e));
        },
      );
    },
    [appId, feed, pages, place, target],
  );

  const disconnect = useCallback(
    async (app: string) => {
      if (!feed) return;
      setError(null);
      try {
        // A hundred at a time, the most one call may tell.
        while ((await feed.disconnectApp({ appKey: app })) > 0);
        setConnections(await feed.connections());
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

  const pageOf = useCallback(
    (key: string) => {
      // The launcher's names for two of them.
      const app = key === "issues" ? "issue-tracker" : key === "docs" ? "drive-docs" : key;
      const pkg = CONNECTABLE.find((c) => c.app === app)?.package;
      return (pkg && pages[pkg]) || null;
    },
    [pages],
  );

  if (!client) return undefined;
  const has = [...added, ...CONNECTABLE.filter((c) => connections?.some((x) => x.app === c.app)).map((c) => c.package)];
  const open = place?.open ?? false;
  return { ...(place?.org && !open ? { add } : {}), added: has, open, pageOf, org: place?.orgName ?? "", connections, pages, connect, connecting, disconnect, otherOrgs: loadOrgs, addFeed, error };
}

/** The apps this cluster has that the feed's organization does not: pick some, approve once. */
function AddApps({ apps }: { apps: ConnectedApps }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const more = CONNECTABLE.filter((c) => apps.pages[c.package] && !apps.added.includes(c.package));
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

/** Settings → Connected apps: which Calimero apps send this feed what needs you. */
export function ConnectedAppsSection({ apps }: { apps: ConnectedApps }) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="controls">
      <SignInOnce />
      <AddApps apps={apps} />
      <section className="panel wide" aria-labelledby="h-connected">
        <h2 id="h-connected">Connected apps</h2>
        <p className="muted">
          Connect opens the app in a new tab, where you confirm. From then on it sends what needs you here, with this page closed
          too, and you answer it from the feed. The first
          time you answer in a channel or board, you allow it with your passkey.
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
            const names = mine.map((c) => c.name || "Unnamed").sort((a, b) => a.localeCompare(b));
            return (
              <li key={app} data-testid={`connected-${app}`}>
                <Badge app={app} size="sm" />
                <div className="connected-text">
                  {apps.pages[pkg] ? (
                    <a className="connected-link" href={apps.pages[pkg]} target="_blank" rel="noopener noreferrer" title={`Open ${name} in a new tab`}>
                      {name}
                    </a>
                  ) : (
                    <strong>{name}</strong>
                  )}
                  <span className="muted">
                    {mine.length > 0
                      ? `${mine.length} ${place}${mine.length === 1 ? "" : "s"}: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}`
                      : apps.connecting === app
                        ? `Finish in the ${name} tab that just opened.`
                        : apps.pages[pkg]
                          ? sends
                          : "Not on this cluster"}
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
                      {busy ? "Disconnecting…" : `Disconnect ${name}`}
                    </button>
                    <button type="button" className="ghost small" disabled={busy} onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="row">
                    {mine.length > 0 && (
                      <button type="button" className="ghost small" onClick={() => setConfirming(app)}>
                        Disconnect
                      </button>
                    )}
                    {mine.length === 0 && (
                      <button
                        type="button"
                        className="primary small"
                        disabled={!apps.pages[pkg] || apps.connections === null}
                        title={`Opens ${name} in a new tab`}
                        onClick={() => apps.connect(app, pkg)}
                      >
                        Connect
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
