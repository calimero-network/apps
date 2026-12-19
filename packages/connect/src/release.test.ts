import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppsReport } from "@calimero-network/mero-js";

import type { KeyValueStorage } from "./client";
import {
  RELEASE_FOLLOW_KEY,
  followInstanceRelease,
  followRelease,
  instancePackage,
  instanceRelease,
  instanceReleaseUrl,
  resolveSource,
  servedRelease,
  type ReleaseClient,
} from "./release";
import { servedNodes } from "./target";
import { withReportRoutes } from "./testing";

function memoryStorage(): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const HOST = `https://${"a".repeat(52)}.apps.calimero.network`;

describe("servedRelease", () => {
  it("is the version segment of a page a node serves", () => {
    expect(servedRelease(`${HOST}/1.2.0/deals/7?x=1`)).toBe("1.2.0");
    expect(servedRelease(`${HOST}/1.2.0-rc.1/`)).toBe("1.2.0-rc.1");
    expect(servedRelease(`http://${"b".repeat(52)}.localhost:2428/0.0.1/`)).toBe("0.0.1");
  });

  it("is null in development, on a static host, and off a release path", () => {
    expect(servedRelease("http://localhost:5173/deals/7")).toBeNull();
    expect(servedRelease("https://kv.vercel.app/1.2.0/")).toBeNull();
    expect(servedRelease(`${HOST}/app/x/`)).toBeNull();
    expect(servedRelease(`${HOST}/`)).toBeNull();
    expect(servedRelease("not a url")).toBeNull();
  });
});

describe("instanceReleaseUrl", () => {
  it("goes through /app/{app}/ with the in-app route, query and fragment", () => {
    expect(instanceReleaseUrl(`${HOST}/1.2.0/deals/7?tab=notes&invite=t#c`, "app 1")).toBe(
      `${HOST}/app/app%201/deals/7?tab=notes&invite=t#c`,
    );
    expect(instanceReleaseUrl(`${HOST}/1.2.0/`, "app-1")).toBe(`${HOST}/app/app-1/`);
  });

  it("is null in development", () => {
    expect(instanceReleaseUrl("http://localhost:5173/deals/7", "app-1")).toBeNull();
  });
});

describe("followRelease", () => {
  it("stays when the instance runs this page's release", () => {
    const navigate = vi.fn();
    expect(followRelease({ app: "app-1", release: "1.2.0", href: `${HOST}/1.2.0/x`, storage: memoryStorage(), navigate })).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("moves to the instance's release with the route and query when it runs another", () => {
    const navigate = vi.fn();
    const storage = memoryStorage();
    const moved = followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.2.0/deals/7?tab=a`, storage, navigate });
    expect(moved).toBe(true);
    expect(navigate).toHaveBeenCalledWith(`${HOST}/app/app-1/deals/7?tab=a`);
    expect(JSON.parse(storage.getItem(RELEASE_FOLLOW_KEY)!)).toMatchObject({ app: "app-1", to: "1.0.0" });
  });

  it("never loops: landing on a page that still differs stays put", () => {
    const navigate = vi.fn();
    const storage = memoryStorage();
    followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.2.0/deals/7`, storage, navigate });
    // An old core redirected to another release of the same WASM: still not 1.0.0.
    expect(followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.1.0/deals/7`, storage, navigate })).toBe(false);
    expect(followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.1.0/deals/7`, storage, navigate })).toBe(false);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("arriving clears the note, so a later upgrade is followed again", () => {
    const navigate = vi.fn();
    const storage = memoryStorage();
    followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.2.0/`, storage, navigate });
    expect(followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.0.0/`, storage, navigate })).toBe(false);
    expect(storage.getItem(RELEASE_FOLLOW_KEY)).toBeNull();
    expect(followRelease({ app: "app-1", release: "1.3.0", href: `${HOST}/1.0.0/`, storage, navigate })).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(2);
  });

  it("a note for another instance or release, or an old one, does not hold a move back", () => {
    const navigate = vi.fn();
    const storage = memoryStorage();
    storage.setItem(RELEASE_FOLLOW_KEY, JSON.stringify({ app: "app-2", to: "1.0.0", at: Date.now() }));
    expect(followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.2.0/`, storage, navigate })).toBe(true);
    storage.setItem(RELEASE_FOLLOW_KEY, JSON.stringify({ app: "app-1", to: "1.0.0", at: 0 }));
    expect(followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.2.0/`, storage, navigate })).toBe(true);
  });

  it("stays in development, with no release known, and with no storage for the note", () => {
    const navigate = vi.fn();
    expect(followRelease({ app: "app-1", release: "1.0.0", href: "http://localhost:5173/", storage: memoryStorage(), navigate })).toBe(false);
    expect(followRelease({ app: "app-1", release: null, href: `${HOST}/1.2.0/`, storage: memoryStorage(), navigate })).toBe(false);
    expect(followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.2.0/`, storage: null, navigate })).toBe(false);
    const throwing: KeyValueStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    };
    expect(followRelease({ app: "app-1", release: "1.0.0", href: `${HOST}/1.2.0/`, storage: throwing, navigate })).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });
});

function client(
  version: string | null,
  org: string | null = "org-1",
): ReleaseClient & { appsReportAll: ReturnType<typeof vi.fn>; apps: { get: ReturnType<typeof vi.fn> } } {
  const appsReportAll = vi.fn(
    async (_scope: string | null) =>
      ({
        apps: [{ app: "app-1", package: version ? { package: "p", version } : null }],
      }) as unknown as AppsReport,
  );
  return withReportRoutes({
    // Only what `instanceRelease` reads of the app.
    apps: { get: vi.fn(async ({ app }: { app: string }) => ({ appId: app, org }) as never) },
    appsReportAll,
  }) as never;
}

describe("instanceRelease", () => {
  it("reads the release from the instance's scope's report", async () => {
    const c = client("1.0.0");
    expect(await instanceRelease(c, "app-1")).toBe("1.0.0");
    expect(c.appsReportAll).toHaveBeenCalledWith("org-1");
    const own = client("1.0.0", null);
    await instanceRelease(own, "app-1");
    expect(own.appsReportAll).toHaveBeenCalledWith(null);
  });

  it("is null when the report does not say or cannot be read", async () => {
    expect(await instanceRelease(client(null), "app-1")).toBeNull();
    expect(await instanceRelease(client("1.0.0"), "app-9")).toBeNull();
    expect(await instanceRelease(withReportRoutes({ apps: { get: async () => Promise.reject(new Error("x")) }, appsReportAll: vi.fn() }) as never, "app-1")).toBeNull();
  });
});

describe("instancePackage", () => {
  it("is the whole package reference the report gives, service included", async () => {
    const c = client("1.0.0");
    const ref = { package: "p", version: "1.0.0", service: "web" };
    c.appsReportAll.mockResolvedValue({ apps: [{ app: "app-1", package: ref }] } as unknown as AppsReport);
    expect(await instancePackage(c, "app-1")).toEqual(ref);
  });

  it("marks a compute-only instance, which only the app record's release says", async () => {
    const c = client("1.0.0");
    c.apps.get.mockResolvedValue({ org: "org-1", release: { package: "p", version: "1.0.0", compute: true } } as never);
    expect(await instancePackage(c, "app-1")).toEqual({ package: "p", version: "1.0.0", compute: true });
  });

  it("is null when the instance is not in the report or the report names no package", async () => {
    expect(await instancePackage(client("1.0.0"), "app-9")).toBeNull();
    expect(await instancePackage(client(null), "app-1")).toBeNull();
  });

  it("fails when the app or its report cannot be read, so a failed read is not \"no release\"", async () => {
    const down = new Error("offline");
    await expect(instancePackage(withReportRoutes({ apps: { get: async () => Promise.reject(down) }, appsReportAll: vi.fn() }) as never, "app-1")).rejects.toBe(down);
    const noReport = client("1.0.0");
    noReport.appsReportAll.mockRejectedValue(down);
    await expect(instancePackage(noReport, "app-1")).rejects.toBe(down);
  });
});

describe("followInstanceRelease", () => {
  it("reads nothing in development", async () => {
    const c = client("1.0.0");
    expect(await followInstanceRelease({ client: c, app: "app-1", href: "http://localhost:5173/", navigate: vi.fn() })).toBe(false);
    expect(c.apps.get).not.toHaveBeenCalled();
  });

  it("stays put when the instance's release cannot be read", async () => {
    const navigate = vi.fn();
    const c = client("1.0.0");
    c.appsReportAll.mockRejectedValue(new Error("offline"));
    const moved = await followInstanceRelease({ client: c, app: "app-1", href: `${HOST}/1.2.0/w`, storage: memoryStorage(), navigate });
    expect(moved).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("moves a served page to the instance's release", async () => {
    const navigate = vi.fn();
    const moved = await followInstanceRelease({
      client: client("1.0.0"),
      app: "app-1",
      href: `${HOST}/1.2.0/w?x=1`,
      storage: memoryStorage(),
      navigate,
    });
    expect(moved).toBe(true);
    expect(navigate).toHaveBeenCalledWith(`${HOST}/app/app-1/w?x=1`);
  });
});

describe("resolveSource", () => {
  const PKG = "com.example.app";
  type Packages = Parameters<typeof resolveSource>[0];
  const clientWith = (get: () => Promise<unknown>) => ({ packages: { get: vi.fn(get) } }) as unknown as Packages & { packages: { get: ReturnType<typeof vi.fn> } };
  const latest = (version: string) => clientWith(async () => ({ latest: version }));
  const failing = () =>
    clientWith(async () => {
      throw new Error("offline");
    });
  afterEach(() => vi.useRealTimers());

  it("is the newest release of the package the account may see", async () => {
    const c = latest("2.0.0");
    expect(await resolveSource(c, { package: PKG }, `${HOST}/1.2.0/`)).toEqual({ package: PKG, version: "2.0.0" });
    expect(c.packages.get).toHaveBeenCalledWith({ package: PKG });
  });

  it("keeps the other fields of the source", async () => {
    expect(await resolveSource(latest("2.0.0"), { package: PKG, extra: 1 } as never, "http://localhost/")).toEqual({ package: PKG, extra: 1, version: "2.0.0" });
  });

  it("is the release the page's deployment offers, without asking", async () => {
    const c = latest("2.0.0");
    const body = { package: PKG, deployment: null, versions: ["1.0.0", "2.0.0"], deployments: [{ id: "dep-a", name: "a", app: "x", version: "1.0.0" }], api: ["https://n1.example"] };
    await servedNodes(HOST, (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch);
    expect(await resolveSource(c, { package: PKG }, `${HOST}/2.0.0/`)).toEqual({ package: PKG, version: "1.0.0" });
    expect(c.packages.get).not.toHaveBeenCalled();
    await servedNodes("");
  });

  it("is the version the source names, without asking", async () => {
    const c = latest("2.0.0");
    expect(await resolveSource(c, { package: PKG, version: "1.4.0" }, `${HOST}/1.2.0/`)).toEqual({ package: PKG, version: "1.4.0" });
    expect(c.packages.get).not.toHaveBeenCalled();
  });

  it("is a raw bundle as it is, without asking", async () => {
    const c = latest("2.0.0");
    expect(await resolveSource(c, "bundle-hash", `${HOST}/1.2.0/`)).toBe("bundle-hash");
    expect(c.packages.get).not.toHaveBeenCalled();
  });

  it("is the release the page is served from when the read fails or names no release", async () => {
    expect(await resolveSource(failing(), { package: PKG }, `${HOST}/1.2.0/`)).toEqual({ package: PKG, version: "1.2.0" });
    expect(await resolveSource(latest(""), { package: PKG }, `${HOST}/1.2.0/`)).toEqual({ package: PKG, version: "1.2.0" });
  });

  it("is the source as given when the read fails and the page names no release", async () => {
    expect(await resolveSource(failing(), { package: PKG }, "http://localhost:5173/")).toEqual({ package: PKG });
  });

  it("falls through like a failure when the read never settles", async () => {
    vi.useFakeTimers();
    const c = clientWith(() => new Promise(() => {}));
    const resolved = resolveSource(c, { package: PKG }, `${HOST}/1.2.0/`);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await resolved).toEqual({ package: PKG, version: "1.2.0" });
  });

  it("waits for a read that answers before the timeout", async () => {
    vi.useFakeTimers();
    const c = clientWith(() => new Promise((resolve) => setTimeout(() => resolve({ latest: "2.0.0" }), 1000)));
    const resolved = resolveSource(c, { package: PKG }, `${HOST}/1.2.0/`);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await resolved).toEqual({ package: PKG, version: "2.0.0" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
