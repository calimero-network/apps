import {
  AppError,
  CalimeroClient,
  CalimeroError,
  ConfirmCancelled,
  ConfirmPromptBlocked,
  LoginRequired,
  type FrontendManifest,
  type CalimeroSession,
} from "@calimero-network/mero-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CLOUD_CONSOLE,
  ConfigError,
  DEPLOY_NOT_GRANTED_MESSAGE,
  LOCAL_NODES,
  NotServedError,
  PASSKEY_UNKNOWN_HERE_MESSAGE,
  PROMPT_BLOCKED_MESSAGE,
  SessionStore,
  appSource,
  appTarget,
  connectTarget,
  createClient,
  describeError,
  describeSignInError,
  pageOffer,
  policyFor,
  resolveTarget,
  servedCluster,
  servedNodes,
  targetKey,
  withServedNodes,
  type KeyValueStorage,
  type Target,
} from "./index";

const CLOUD = {
  VITE_CALIMERO_CLUSTER: "eu-shared-1",
  VITE_CALIMERO_MIN_RELEASE: "2.3.109",
};

describe("resolveTarget", () => {
  it("uses the merod local nodes on the dev server", () => {
    expect(resolveTarget({ DEV: true })).toEqual({ kind: "local", nodes: [...LOCAL_NODES] });
  });

  it("takes the local nodes from VITE_CALIMERO_NODES, trimmed", () => {
    expect(
      resolveTarget({ DEV: true, VITE_CALIMERO_NODES: " http://127.0.0.1:2601/ ,http://127.0.0.1:2602" }),
    ).toEqual({ kind: "local", nodes: ["http://127.0.0.1:2601", "http://127.0.0.1:2602"] });
  });

  it("refuses a node that is not an http(s) URL", () => {
    expect(() => resolveTarget({ DEV: true, VITE_CALIMERO_NODES: "localhost:2501" })).toThrow(ConfigError);
    expect(() => resolveTarget({ DEV: true, VITE_CALIMERO_NODES: "ftp://x" })).toThrow(ConfigError);
  });

  it("uses the cloud cluster in a production build", () => {
    expect(resolveTarget({ DEV: false, ...CLOUD, VITE_CALIMERO_ZONE: "europe-west4-a" })).toEqual({
      kind: "cloud",
      cluster: "eu-shared-1",
      minReleaseVersion: "2.3.109",
      zone: "europe-west4-a",
    });
  });

  it("refuses a production build that names no cluster or no trust floor", () => {
    expect(() => resolveTarget({ DEV: false })).toThrow(/VITE_CALIMERO_CLUSTER/);
    expect(() => resolveTarget({ DEV: false, VITE_CALIMERO_CLUSTER: "eu-shared-1" })).toThrow(
      /VITE_CALIMERO_MIN_RELEASE/,
    );
  });

  it("reaches an attested node directly by URL, with no directory and no picker", () => {
    expect(
      resolveTarget({
        DEV: false,
        VITE_CALIMERO_TARGET: "node",
        VITE_CALIMERO_NODES: "https://node.example.com/, https://node-2.example.com",
        VITE_CALIMERO_MIN_RELEASE: "2.3.109",
      }),
    ).toEqual({
      kind: "cloud",
      cluster: "node.example.com",
      direct: true,
      nodes: ["https://node.example.com", "https://node-2.example.com"],
      minReleaseVersion: "2.3.109",
    });
  });

  it("refuses a node target with no URL, a plain-http URL or no trust floor", () => {
    const floor = { VITE_CALIMERO_MIN_RELEASE: "2.3.109" };
    expect(() => resolveTarget({ VITE_CALIMERO_TARGET: "node", ...floor })).toThrow(/VITE_CALIMERO_NODES/);
    expect(() =>
      resolveTarget({ VITE_CALIMERO_TARGET: "node", VITE_CALIMERO_NODES: "http://node.example.com", ...floor }),
    ).toThrow(/not https/);
    expect(() =>
      resolveTarget({ VITE_CALIMERO_TARGET: "node", VITE_CALIMERO_NODES: "https://node.example.com" }),
    ).toThrow(/VITE_CALIMERO_MIN_RELEASE/);
  });

  it("lets VITE_CALIMERO_TARGET override the mode either way", () => {
    expect(resolveTarget({ DEV: false, VITE_CALIMERO_TARGET: "local" }).kind).toBe("local");
    expect(resolveTarget({ DEV: true, VITE_CALIMERO_TARGET: "cloud", ...CLOUD }).kind).toBe("cloud");
    expect(() => resolveTarget({ VITE_CALIMERO_TARGET: "staging" })).toThrow(ConfigError);
  });
});

describe("policyFor", () => {
  it("trusts mock quotes for local nodes only", () => {
    expect(policyFor({ kind: "local", nodes: [...LOCAL_NODES] })).toEqual({ allowMock: true });
    const cloud = policyFor(resolveTarget({ ...CLOUD }));
    expect(cloud).toEqual({ release: { minReleaseVersion: "2.3.109" } });
    expect(cloud.allowMock).toBeUndefined();
  });
});

describe("staging", () => {
  const STAGING_HOST = "abc.apps.relay.staging.cloud.calimero.network";
  const SERVED = ["https://n1.staging.example"];
  const FLOOR = { VITE_CALIMERO_MIN_RELEASE: "2.3.136" };

  it("trusts staging's debug node images on a page staging serves, from its hostname alone", async () => {
    const target = await connectTarget(FLOOR, { servedNodes: async () => SERVED, host: STAGING_HOST });
    expect(target).toEqual({
      kind: "cloud",
      cluster: STAGING_HOST,
      nodes: SERVED,
      minReleaseVersion: "2.3.136",
      environment: "staging",
    });
    expect(policyFor(target)).toEqual({
      release: {
        minReleaseVersion: "2.3.136",
        profiles: ["locked-read-only", "debug", "debug-read-only"],
        allowDebugProfile: true,
      },
    });
  });

  it("never trusts a debug image on a page production serves, a look-alike host or a port", async () => {
    for (const host of [
      "abc.apps.calimero.network",
      "abc.apps.calimero.network:443",
      "apps.relay.staging.cloud.calimero.network.evil.example",
      "evil-apps.relay.staging.cloud.calimero.network",
    ]) {
      const target = await connectTarget(FLOOR, { servedNodes: async () => SERVED, host });
      expect(policyFor(target), host).toEqual({ release: { minReleaseVersion: "2.3.136" } });
    }
  });

  it("decides a served page's trust by its hostname alone, whatever the bundle was built with", async () => {
    const STRICT = { release: { minReleaseVersion: "2.3.136" } };
    const STAGED = {
      release: {
        minReleaseVersion: "2.3.136",
        profiles: ["locked-read-only", "debug", "debug-read-only"],
        allowDebugProfile: true,
      },
    };
    const PROD_HOST = "abc.apps.calimero.network";
    const served = { servedNodes: async () => SERVED };
    const builds = [
      FLOOR,
      { ...FLOOR, VITE_CALIMERO_ENV: "staging" },
      { ...FLOOR, VITE_CALIMERO_ENV: "production" },
      { ...FLOOR, VITE_CALIMERO_CLUSTER: "eu-shared-1", VITE_CALIMERO_ENV: "staging" },
      { ...FLOOR, VITE_CALIMERO_CLUSTER: "eu-shared-1" },
    ];
    for (const build of builds) {
      // Served on production: locked-read-only only, even from a bundle built for staging.
      const prod = await connectTarget(build, { ...served, host: PROD_HOST });
      expect(policyFor(prod), JSON.stringify(build)).toEqual(STRICT);
      // Served on staging: any of staging's profiles, even from a bundle built for production.
      const staging = await connectTarget(build, { ...served, host: STAGING_HOST });
      expect(policyFor(staging), JSON.stringify(build)).toEqual(STAGED);
      // A custom domain or an unknown host is never staging.
      const custom = await connectTarget(build, { ...served, host: "kv.example.com" });
      expect(policyFor(custom), JSON.stringify(build)).toEqual(STRICT);
    }
  });

  it("lets a build that names staging (Vercel) ask staging's directory and trust its debug images", () => {
    const target = resolveTarget({ ...CLOUD, VITE_CALIMERO_CLUSTER: "staging-1", VITE_CALIMERO_ENV: "staging" });
    expect(target).toEqual({
      kind: "cloud",
      cluster: "staging-1",
      minReleaseVersion: "2.3.109",
      directory: "https://manager.staging.cloud.calimero.network/api/directory",
      environment: "staging",
    });
    expect(policyFor(target)).toEqual({
      release: {
        minReleaseVersion: "2.3.109",
        profiles: ["locked-read-only", "debug", "debug-read-only"],
        allowDebugProfile: true,
      },
    });
    // An explicit directory still wins.
    expect(
      resolveTarget({ ...CLOUD, VITE_CALIMERO_ENV: "staging", VITE_CALIMERO_DIRECTORY: "https://dir.example" }),
    ).toMatchObject({ directory: "https://dir.example", environment: "staging" });
  });

  it("is production by default and refuses any other environment", () => {
    expect(resolveTarget({ ...CLOUD, VITE_CALIMERO_ENV: "production" })).toEqual(resolveTarget({ ...CLOUD }));
    expect(() => resolveTarget({ ...CLOUD, VITE_CALIMERO_ENV: "dev" })).toThrow(/VITE_CALIMERO_ENV/);
  });

  it("asks staging's directory where the package runs when a staging build names no cluster", async () => {
    const fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ clusters: [{ cluster: "staging-1", primary: true, nodes: [{ url: "https://s1.example" }] }] }),
        { status: 200 },
      ),
    ) as unknown as typeof globalThis.fetch;
    const target = await connectTarget(
      { ...FLOOR, VITE_CALIMERO_ENV: "staging" },
      { servedNodes: async () => null, package: "com.calimero.kv-store", fetch },
    );
    expect(fetch).toHaveBeenCalledWith(
      "https://manager.staging.cloud.calimero.network/api/directory/package/com.calimero.kv-store",
      expect.anything(),
    );
    expect(target).toMatchObject({ cluster: "staging-1", environment: "staging" });
    expect(policyFor(target).release?.allowDebugProfile).toBe(true);
  });
});

describe("targetKey", () => {
  it("keeps sessions for a direct node apart from a cloud cluster", () => {
    const node = resolveTarget({
      VITE_CALIMERO_TARGET: "node",
      VITE_CALIMERO_NODES: "https://node.example.com",
      VITE_CALIMERO_MIN_RELEASE: "2.3.109",
    });
    expect(targetKey(node)).toBe("node:https://node.example.com");
    expect(targetKey(resolveTarget({ ...CLOUD }))).toBe("cloud:eu-shared-1");
    expect(policyFor(node)).toEqual({ release: { minReleaseVersion: "2.3.109" } });
  });
});

describe("appSource", () => {
  it("is the dev bundle when one was deployed, else the package", () => {
    expect(appSource({ VITE_CALIMERO_BUNDLE: "ab12" }, "com.example.app")).toBe("ab12");
    expect(appSource({}, "com.example.app")).toEqual({ package: "com.example.app" });
    expect(appSource({ VITE_CALIMERO_PACKAGE: "com.example.other", VITE_CALIMERO_VERSION: "1.2.3" }, "x.y")).toEqual({
      package: "com.example.other",
      version: "1.2.3",
    });
  });
});

describe("createClient", () => {
  it("fails over across the local nodes in order", async () => {
    const client = await createClient({ kind: "local", nodes: ["http://a:1", "http://b:2", "http://c:3"] });
    expect(client.nodeUrl).toBe("http://a:1");
    expect(client.nodes).toEqual(["http://a:1", "http://b:2", "http://c:3"]);
  });

  it("reaches a cloud cluster by name through the directory", async () => {
    const connect = vi.spyOn(CalimeroClient, "connect").mockResolvedValue({ useHolder: () => {} } as unknown as CalimeroClient);
    await createClient({ kind: "cloud", cluster: "eu-shared-1", minReleaseVersion: "2.3.109", zone: "z" });
    expect(connect).toHaveBeenCalledWith({
      cluster: "eu-shared-1",
      zone: "z",
      policy: { release: { minReleaseVersion: "2.3.109" } },
    });
    connect.mockRestore();
  });
});

class MemoryStorage implements KeyValueStorage {
  readonly items = new Map<string, string>();
  writes = 0;
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.writes += 1;
    this.items.set(key, value);
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
}

const SESSION: CalimeroSession = { accountId: "acct", sessionToken: "s", refreshToken: "r", expiresAt: 1 };
const LOCAL: Target = { kind: "local", nodes: [...LOCAL_NODES] };

describe("SessionStore", () => {
  it("keeps one session per app and per target", () => {
    const storage = new MemoryStorage();
    new SessionStore("kv-store", LOCAL, storage).save(SESSION);
    expect(new SessionStore("kv-store", LOCAL, storage).load()).toEqual(SESSION);
    expect(new SessionStore("other-app", LOCAL, storage).load()).toBeNull();
    const cloud = resolveTarget({ ...CLOUD });
    expect(new SessionStore("kv-store", cloud, storage).load()).toBeNull();
    expect(new SessionStore("kv-store", cloud, storage).key).toBe(`calimero-session:kv-store:${targetKey(cloud)}`);
  });

  it("drops a stored value that is not a session", () => {
    const storage = new MemoryStorage();
    const store = new SessionStore("kv-store", LOCAL, storage);
    storage.setItem(store.key, JSON.stringify({ accountId: "acct" }));
    expect(store.load()).toBeNull();
    expect(storage.items.has(store.key)).toBe(false);
    storage.setItem(store.key, "{not json");
    expect(store.load()).toBeNull();
  });

  it("writes only when the client's session changed", () => {
    const storage = new MemoryStorage();
    const store = new SessionStore("kv-store", LOCAL, storage);
    store.sync({ session: undefined });
    expect(storage.writes).toBe(0);
    store.sync({ session: SESSION });
    store.sync({ session: { ...SESSION } });
    expect(storage.writes).toBe(1);
    store.sync({ session: { ...SESSION, refreshToken: "r2" } });
    expect(storage.writes).toBe(2);
  });

  it("keeps the stored copy current, and takes another tab's session rather than swap a used token", async () => {
    const storage = new MemoryStorage();
    const store = new SessionStore("kv-store", LOCAL, storage);
    const soon = Math.floor(Date.now() / 1000) + 600;
    let swaps = 0;
    const tab = () => {
      const client = {
        session: undefined as typeof SESSION | undefined,
        transport: {
          useSession: (s: typeof SESSION) => void (client.session = s),
          refresh: async () => {
            const next = { ...SESSION, refreshToken: `swap-${++swaps}`, expiresAt: soon + swaps };
            client.transport.useSession(next);
            return next;
          },
        },
      };
      new SessionStore("kv-store", LOCAL, storage).keep(client);
      return client;
    };
    const [a, b] = [tab(), tab()];
    a.transport.useSession({ ...SESSION, expiresAt: 1 });
    b.transport.useSession({ ...SESSION, expiresAt: 1 });
    await Promise.all([a.transport.refresh(), a.transport.refresh()]);
    expect(swaps).toBe(1);
    expect(store.load()?.refreshToken).toBe("swap-1");
    await b.transport.refresh();
    expect(swaps).toBe(1);
    expect(b.session?.refreshToken).toBe("swap-1");
  });

  it("does not store again the session a refresh under way at the sign-out brings", async () => {
    const storage = new MemoryStorage();
    const store = new SessionStore("kv-store", LOCAL, storage);
    let answer!: () => void;
    const client = {
      session: SESSION as typeof SESSION | undefined,
      transport: {
        useSession: (s: typeof SESSION) => void (client.session = s),
        refresh: () =>
          new Promise<typeof SESSION>((done) => {
            answer = () => {
              const next = { ...SESSION, refreshToken: "late" };
              client.transport.useSession(next);
              done(next);
            };
          }),
      },
    };
    store.keep(client);
    store.save(SESSION);
    const swap = client.transport.refresh();
    await vi.waitFor(() => expect(answer).toBeDefined());
    store.clear();
    answer();
    await swap;
    expect(store.load()).toBeNull();
    client.transport.useSession(SESSION);
    expect(store.load()).toEqual(SESSION);
  });

  it("restores a stored session onto the client", () => {
    const storage = new MemoryStorage();
    const store = new SessionStore("kv-store", LOCAL, storage);
    const useSession = vi.fn();
    expect(store.restore({ useSession })).toBe(false);
    store.save(SESSION);
    expect(store.restore({ useSession })).toBe(true);
    expect(useSession).toHaveBeenCalledWith(SESSION);
    store.clear();
    expect(store.load()).toBeNull();
  });
});

describe("describeError", () => {
  it("names an app error by its code and fields", () => {
    const e = new AppError("x", { code: "NotFound", fields: { key: "k" } });
    expect(describeError(e)).toBe(`${e.appCode} ${JSON.stringify(e.fields)}`);
    expect(describeError(new LoginRequired("no session"))).toBe("Sign in first.");
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("plain")).toBe("plain");
  });

  it("tells a blocked passkey prompt from a cancelled one", () => {
    const browser = Object.assign(new Error("A request is already pending."), { name: "OperationError" });
    expect(describeError(new ConfirmPromptBlocked(browser))).toBe(PROMPT_BLOCKED_MESSAGE);
    expect(describeError(new ConfirmCancelled(browser))).toBe("The passkey prompt was cancelled.");
  });

  it("tells an end user an app this cluster offers no deployment of is not available yet", () => {
    const refused = new CalimeroError(403, "DEPLOY_NOT_GRANTED", "This cluster only lets Calimero Cloud deployers install apps");
    expect(describeError(refused)).toBe(DEPLOY_NOT_GRANTED_MESSAGE);
  });
});

describe("describeSignInError", () => {
  // What the node answers a sign-in with a passkey it has no account for: a
  // passkey from another cluster, or from before this one was recreated.
  // Seen on eu-shared-1 as "Sign in first." in every app's sign-in popup.
  const unknown = () => new LoginRequired("unknown passkey");

  it("says a passkey this cluster does not know is unknown here, not 'Sign in first.'", () => {
    expect(describeSignInError(unknown())).toBe(PASSKEY_UNKNOWN_HERE_MESSAGE);
    expect(describeSignInError(unknown())).not.toBe("Sign in first.");
  });

  it("knows core's dedicated code, before and after mero-js maps it to its own class", () => {
    // mero-js 29 has no class for it yet: a plain CalimeroError with the code.
    expect(describeSignInError(new CalimeroError(401, "PASSKEY_UNKNOWN_HERE", "this passkey belongs to another Calimero cluster"))).toBe(
      PASSKEY_UNKNOWN_HERE_MESSAGE,
    );
    const mapped = Object.assign(new CalimeroError(401, "PASSKEY_UNKNOWN_HERE", "x"), { name: "PasskeyUnknownHere" });
    expect(describeSignInError(mapped)).toBe(PASSKEY_UNKNOWN_HERE_MESSAGE);
  });

  it("shows the node's reason for any other refused ceremony", () => {
    expect(describeSignInError(new LoginRequired("signature counter did not advance"))).toBe(
      "The cluster refused this passkey: signature counter did not advance",
    );
  });

  it("leaves every other error to describeError", () => {
    expect(describeSignInError(new Error("boom"))).toBe("boom");
    const e = new AppError("x", { code: "NotFound", fields: {} });
    expect(describeSignInError(e)).toBe(describeError(e));
  });
});

describe("served frontends", () => {
  const json = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("reads the cluster's API URLs from /.well-known/calimero.json", async () => {
    const fetcher = json({ package: "com.x", api: ["https://n1.example", "https://n2.example", 7] });
    expect(await servedNodes("https://abc.apps.example", fetcher)).toEqual(["https://n1.example", "https://n2.example"]);
    expect(fetcher).toHaveBeenCalledWith("https://abc.apps.example/.well-known/calimero.json", expect.anything());
  });

  it("is null off a served page", async () => {
    expect(await servedNodes("https://x.vercel.app", json({}, 404))).toBeNull();
    expect(await servedNodes("https://x.example", json({ api: [] }))).toBeNull();
    expect(await servedNodes("", json({ api: ["https://n"] }))).toBeNull();
    const broken = vi.fn(async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    expect(await servedNodes("https://x.example", broken)).toBeNull();
  });

  it("puts the served nodes on a cloud target and uses them instead of the directory", async () => {
    const cloud = resolveTarget({ ...CLOUD });
    const served = await withServedNodes(cloud, async () => ["https://n1.example", "https://n2.example"], "abc.apps.example", () => "eu-shared-1");
    expect(served).toEqual({ ...cloud, nodes: ["https://n1.example", "https://n2.example"] });
    expect(await withServedNodes(cloud, async () => null)).toEqual(cloud);
    expect(await withServedNodes(LOCAL, async () => ["https://n"])).toEqual(LOCAL);

    const connect = vi.spyOn(CalimeroClient, "connect");
    const client = await createClient(served);
    expect(connect).not.toHaveBeenCalled();
    expect(client.nodes).toEqual(["https://n1.example", "https://n2.example"]);
    connect.mockRestore();
  });
});

describe("connectTarget", () => {
  const SERVED = ["https://n1.example", "https://n2.example"];
  const HOST = "abc.apps.example";
  const FLOOR = { VITE_CALIMERO_MIN_RELEASE: "2.3.136" };

  it("connects a served page to the nodes that serve it with no VITE_CALIMERO_CLUSTER", async () => {
    const target = await connectTarget(FLOOR, { servedNodes: async () => SERVED, host: HOST });
    expect(target).toEqual({ kind: "cloud", cluster: HOST, nodes: SERVED, minReleaseVersion: "2.3.136" });
    expect(targetKey(target)).toBe(`cloud:${HOST}`);
    expect(policyFor(target)).toEqual({ release: { minReleaseVersion: "2.3.136" } });

    const connect = vi.spyOn(CalimeroClient, "connect");
    const client = await createClient(target);
    expect(connect).not.toHaveBeenCalled();
    expect(client.nodes).toEqual(SERVED);
    connect.mockRestore();
  });

  it("still needs the attestation floor on a served page", async () => {
    await expect(connectTarget({}, { servedNodes: async () => SERVED, host: HOST })).rejects.toThrow(
      /VITE_CALIMERO_MIN_RELEASE is not set/,
    );
  });

  it("tells a page no cluster serves, built without a cluster or a package, to open the app from Calimero Cloud", async () => {
    const failure = connectTarget(FLOOR, { servedNodes: async () => null, app: "kv-store" });
    await expect(failure).rejects.toBeInstanceOf(NotServedError);
    await expect(failure).rejects.toBeInstanceOf(ConfigError);
    await expect(failure).rejects.toThrow(/kv-store's listing page; open the app from Calimero Cloud/);
    await expect(failure).rejects.toThrow(CLOUD_CONSOLE);
    await expect(failure).rejects.toThrow(/VITE_CALIMERO_CLUSTER is not set/);
    expect(CLOUD_CONSOLE).toBe("https://cloud.calimero.network");
  });

  it("keeps every other path as resolveTarget and withServedNodes had it", async () => {
    const none = async () => null;
    expect(await connectTarget({ DEV: true }, { servedNodes: none })).toEqual(LOCAL);
    expect(await connectTarget({ ...CLOUD }, { servedNodes: none })).toEqual(resolveTarget({ ...CLOUD }));
    expect(
      await connectTarget({ ...CLOUD }, { servedNodes: async () => SERVED, host: HOST, servedCluster: () => "eu-shared-1" }),
    ).toEqual({ ...resolveTarget({ ...CLOUD }), nodes: SERVED });
    await expect(connectTarget({ VITE_CALIMERO_TARGET: "moon" }, { servedNodes: none })).rejects.toThrow(
      /VITE_CALIMERO_TARGET/,
    );
    // The served list is not even asked for when the build names its cluster or runs locally.
    const find = vi.fn(async () => SERVED);
    await connectTarget({ DEV: true }, { servedNodes: find });
    expect(find).not.toHaveBeenCalled();
  });
});

describe("the cluster a served page connects to, read at runtime", () => {
  // One signed bundle, built with production's cluster and floor, is staged and
  // then promoted: on staging it must be staging's cluster, by what serves it.
  const PROD_BUILD = { VITE_CALIMERO_CLUSTER: "eu-shared-1", VITE_CALIMERO_MIN_RELEASE: "2.3.137" };
  const STAGING_HOST = "abc.apps.relay.staging.cloud.calimero.network";
  const PROD_HOST = "abc.apps.calimero.network";
  const SERVED = ["https://n1.example"];

  it("names the cluster that serves the page, not the build's", async () => {
    const staging = await connectTarget(PROD_BUILD, {
      servedNodes: async () => SERVED,
      host: STAGING_HOST,
      servedCluster: () => "eu-shared-staging-1",
    });
    expect(staging).toEqual({
      kind: "cloud",
      cluster: "eu-shared-staging-1",
      nodes: SERVED,
      minReleaseVersion: "2.3.137",
      environment: "staging",
    });
    expect(targetKey(staging)).toBe("cloud:eu-shared-staging-1");

    // On production the same file keys its sessions as before: merod's --cluster is the directory's name.
    const prod = await connectTarget(PROD_BUILD, {
      servedNodes: async () => SERVED,
      host: PROD_HOST,
      servedCluster: () => "eu-shared-1",
    });
    expect(targetKey(prod)).toBe(targetKey(resolveTarget(PROD_BUILD)));
  });

  it("falls back to the page's host when the node does not name its cluster", async () => {
    const target = await connectTarget(PROD_BUILD, { servedNodes: async () => SERVED, host: STAGING_HOST, servedCluster: () => null });
    expect(target.kind === "cloud" && target.cluster).toBe(STAGING_HOST);
  });

  it("keeps the build's cluster for a page no cluster serves", async () => {
    const target = await connectTarget(PROD_BUILD, { servedNodes: async () => null, host: STAGING_HOST, servedCluster: () => "eu-shared-staging-1" });
    expect(target).toEqual(resolveTarget(PROD_BUILD));
  });

  it("never takes the floor or the trust profile from what serves the page", async () => {
    for (const host of [PROD_HOST, "kv.example.com"]) {
      const target = await connectTarget(PROD_BUILD, {
        servedNodes: async () => SERVED,
        host,
        servedCluster: () => "eu-shared-staging-1",
      });
      // A manifest naming a staging cluster widens nothing: production's page trusts locked-read-only only.
      expect(policyFor(target), host).toEqual({ release: { minReleaseVersion: "2.3.137" } });
    }
  });

  it("reads the cluster from the served manifest, as a name only", () => {
    const manifest = (cluster: unknown) => ({ package: "p", versions: [], deployments: [], api: [], cluster }) as unknown as FrontendManifest;
    expect(servedCluster(manifest("eu-shared-staging-1"))).toBe("eu-shared-staging-1");
    expect(servedCluster(manifest(" eu-shared-1 "))).toBe("eu-shared-1");
    for (const bad of [undefined, null, "", "a/b", "https://x", 7]) expect(servedCluster(manifest(bad)), String(bad)).toBeNull();
    expect(servedCluster(null)).toBeNull();
  });

  it("reads the manifest servedNodes fetched", async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify({ package: "p", cluster: "eu-shared-staging-1", versions: [], deployments: [], api: SERVED }), {
        status: 200,
      })) as typeof fetch;
    expect(await servedNodes("https://" + STAGING_HOST, fetcher)).toEqual(SERVED);
    expect(servedCluster()).toBe("eu-shared-staging-1");
    expect(await withServedNodes(resolveTarget(PROD_BUILD), async () => SERVED, STAGING_HOST)).toMatchObject({
      cluster: "eu-shared-staging-1",
      environment: "staging",
    });
  });
});

describe("connectTarget, by package", () => {
  const FLOOR = { VITE_CALIMERO_MIN_RELEASE: "2.3.136" };
  const PKG = "com.calimero.kv-store";
  const notServed = async () => null;
  const WHERE = {
    package: PKG,
    label: "2g7omgwwdshuse6hygzvhssf4w3ute5zc3vjlpor7zknkoyrwxdq",
    url: "https://2g7omgwwdshuse6hygzvhssf4w3ute5zc3vjlpor7zknkoyrwxdq.apps.calimero.network/",
    clusters: [
      { cluster: "us-shared-1", primary: false, nodes: [{ id: "u1", url: "https://u1.example", zone: "us", weight: 1 }] },
      {
        cluster: "eu-shared-1",
        primary: true,
        nodes: [
          { id: "e1", url: "https://e1.example", zone: "eu-west", weight: 1 },
          { id: "e2", url: "https://e2.example", zone: "eu-central", weight: 5 },
          { id: "e3", url: "https://e3.example", zone: "eu-west", weight: 3 },
        ],
      },
    ],
    refreshAfterSeconds: 300,
  };
  const answer = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

  it("asks the directory where the package runs and connects to its primary cluster", async () => {
    const fetch = answer(WHERE);
    const target = await connectTarget(FLOOR, { servedNodes: notServed, package: PKG, fetch });
    expect(fetch).toHaveBeenCalledWith(
      "https://manager.cloud.calimero.network/api/directory/package/com.calimero.kv-store",
      expect.anything(),
    );
    // Heaviest first.
    expect(target).toEqual({
      kind: "cloud",
      cluster: "eu-shared-1",
      nodes: ["https://e2.example", "https://e3.example", "https://e1.example"],
      minReleaseVersion: "2.3.136",
    });
  });

  it("puts the build's zone first, honours VITE_CALIMERO_DIRECTORY and VITE_CALIMERO_PACKAGE", async () => {
    const fetch = answer(WHERE);
    const target = await connectTarget(
      {
        ...FLOOR,
        VITE_CALIMERO_ZONE: "eu-west",
        VITE_CALIMERO_DIRECTORY: "https://staging.example/api/v2/directory/",
        VITE_CALIMERO_PACKAGE: "com.example.fork",
      },
      { servedNodes: notServed, package: PKG, fetch },
    );
    expect(fetch).toHaveBeenCalledWith("https://staging.example/api/v2/directory/package/com.example.fork", expect.anything());
    expect(target).toEqual({
      kind: "cloud",
      cluster: "eu-shared-1",
      zone: "eu-west",
      directory: "https://staging.example/api/v2/directory/",
      nodes: ["https://e3.example", "https://e1.example", "https://e2.example"],
      minReleaseVersion: "2.3.136",
    });
  });

  it("says the package runs nowhere when the directory does not know it", async () => {
    const failure = connectTarget(FLOOR, { servedNodes: notServed, package: PKG, app: "kv-store", fetch: answer({}, 404) });
    await expect(failure).rejects.toBeInstanceOf(NotServedError);
    await expect(failure).rejects.toThrow(/no Calimero Cloud cluster runs com\.calimero\.kv-store/);
    await expect(failure).rejects.toThrow(CLOUD_CONSOLE);
  });

  it("does not look the package up without the attestation floor, and lets VITE_CALIMERO_CLUSTER override it", async () => {
    const fetch = answer(WHERE);
    await expect(connectTarget({}, { servedNodes: notServed, package: PKG, fetch })).rejects.toBeInstanceOf(NotServedError);
    expect(fetch).not.toHaveBeenCalled();
    expect(await connectTarget({ ...CLOUD }, { servedNodes: notServed, package: PKG, fetch })).toEqual(resolveTarget({ ...CLOUD }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("prefers the cluster serving the page to the directory", async () => {
    const fetch = answer(WHERE);
    const target = await connectTarget(FLOOR, { servedNodes: async () => ["https://n1.example"], host: "abc.apps.example", package: PKG, fetch });
    expect(target).toMatchObject({ cluster: "abc.apps.example", nodes: ["https://n1.example"] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails as unavailable, not misconfigured, when the directory cannot be reached or answers nonsense", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    const offline = connectTarget(FLOOR, { servedNodes: notServed, package: PKG, fetch: down });
    await expect(offline).rejects.toThrow(/could not ask .* where com\.calimero\.kv-store runs/);
    await expect(offline).rejects.not.toBeInstanceOf(ConfigError);
    await expect(connectTarget(FLOOR, { servedNodes: notServed, package: PKG, fetch: answer({}, 503) })).rejects.toThrow(/503/);
    await expect(
      connectTarget(FLOOR, { servedNodes: notServed, package: PKG, fetch: answer({ clusters: [{ cluster: "x", primary: true, nodes: [] }] }) }),
    ).rejects.toThrow(/no primary cluster with nodes/);
  });
});

describe("creating from the page's deployment", () => {
  const PKG = "com.example.app";
  const manifest = (fields: Partial<FrontendManifest> = {}): FrontendManifest => ({
    package: PKG,
    deployment: null,
    versions: ["1.0.0", "2.0.0"],
    deployments: [],
    api: ["https://n1.example"],
    ...fields,
  });
  const offer = (id: string, version = "1.0.0") => ({ id, name: id, app: `app-${id}`, version });
  const PAGE = "https://abc.apps.example/1.0.0/";
  let storage: KeyValueStorage & { map: Map<string, string> };
  beforeEach(() => {
    const map = new Map<string, string>();
    storage = { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
  });

  it("is the page's ?deployment=, kept for the tab once in-app navigation drops it", () => {
    expect(pageOffer(PKG, `${PAGE}?deployment=dep-q`, storage, null)).toEqual({ id: "dep-q" });
    expect(pageOffer(PKG, `${PAGE}lobby`, storage, null)).toEqual({ id: "dep-q" });
    expect(pageOffer(PKG, `${PAGE}?deployment=dep-r`, storage, null)).toEqual({ id: "dep-r" });
  });

  it("takes the offered version from the served manifest", () => {
    const served = manifest({ deployments: [offer("dep-a", "1.0.0"), offer("dep-q", "2.0.0")] });
    expect(pageOffer(PKG, `${PAGE}?deployment=dep-q`, storage, served)).toEqual({ id: "dep-q", version: "2.0.0" });
  });

  it("ignores a ?deployment= the served manifest does not list for the package", () => {
    const served = manifest({ deployments: [offer("dep-a")] });
    expect(pageOffer(PKG, `${PAGE}?deployment=dep-x`, storage, served)).toEqual({ id: "dep-a", version: "1.0.0" });
    expect(pageOffer(PKG, `${PAGE}?deployment=dep-x`, storage, manifest())).toBeNull();
  });

  it("is the served manifest's own deployment on a deployment's host", () => {
    const served = manifest({ deployment: "dep-b", deployments: [offer("dep-a"), offer("dep-b", "2.0.0")] });
    expect(pageOffer(PKG, PAGE, storage, served)).toEqual({ id: "dep-b", version: "2.0.0" });
  });

  it("is the package's only offer, and none when there are several", () => {
    expect(pageOffer(PKG, PAGE, storage, manifest({ deployments: [offer("dep-a")] }))).toEqual({ id: "dep-a", version: "1.0.0" });
    expect(pageOffer(PKG, PAGE, storage, manifest({ deployments: [offer("dep-a"), offer("dep-b")] }))).toBeNull();
    expect(pageOffer(PKG, PAGE, storage, manifest())).toBeNull();
    expect(pageOffer("com.example.other", PAGE, storage, manifest({ deployments: [offer("dep-a")] }))).toBeNull();
  });

  it("is none in development and on an open cluster", () => {
    expect(pageOffer(PKG, "http://localhost:5173/", storage, null)).toBeNull();
  });

  it("reads the served manifest servedNodes fetched", async () => {
    window.history.replaceState(null, "", "/");
    sessionStorage.clear();
    const body = manifest({ deployments: [offer("dep-a", "2.0.0")] });
    const fetcher = vi.fn(async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    expect(await servedNodes("https://abc.apps.example", fetcher)).toEqual(["https://n1.example"]);
    expect(pageOffer(PKG)).toEqual({ id: "dep-a", version: "2.0.0" });
  });

  it("creates from the deployment, which decides the version", () => {
    expect(appTarget({ package: PKG, version: "2.0.0" }, { id: "dep-a", version: "1.0.0" })).toEqual({ package: PKG, deployment: "dep-a" });
    expect(appTarget({ package: PKG }, { id: "dep-a" })).toEqual({ package: PKG, deployment: "dep-a" });
    expect(appTarget({ package: PKG, version: "2.0.0" }, null)).toEqual({ package: PKG, version: "2.0.0" });
    expect(appTarget("ab12", { id: "dep-a" })).toEqual({ bundle: "ab12" });
  });
});
