import { describe, expect, it, vi } from "vitest";
import { CalimeroError } from "@calimero-network/mero-js";

import {
  ConsentKindMissing,
  coreShareLinks,
  finishShareConsent,
  resumeShareConsentRoute,
  SHARE_CONSENT_KEY,
  shareConsentIntent,
  type ShareLinkClient,
  type ShareLinkContract,
} from "./shareLinks";
import { SHARE_LINK_LABEL, SHARE_LINK_RATE } from "./share";

const APP = "app-sylence-1";
const LINK = "11".repeat(32);
const TOKEN = "pl_" + "T".repeat(43);
const RETURN = "https://sylence.apps.example.com/";

function memory() {
  const kv = new Map<string, string>();
  return {
    kv,
    getItem: (k: string) => kv.get(k) ?? null,
    setItem: (k: string, v: string) => void kv.set(k, v),
    removeItem: (k: string) => void kv.delete(k),
  };
}

/** A client bound to Sylence's frontend (`/auth/me` names the package) or not. */
function client({ bound = false, create }: { bound?: boolean; create?: () => Promise<unknown> } = {}) {
  const publicLinkCreate = vi.fn(create ?? (async () => ({ link: LINK, token: TOKEN })));
  const publicLinkRevoke = vi.fn(async () => ({}));
  const openConsentPage = vi.fn(
    async (_request: unknown, options?: { confirm?: (s: { requestId: string; code: string; url: string }) => Promise<boolean> }) => {
      const started = { requestId: "r1", code: "123456", url: "https://node.example.com/consent/r1" };
      await options?.confirm?.(started);
      return started;
    },
  );
  const c = {
    auth: { me: async () => (bound ? { accountId: "acc", app: "com.calimero.sylence" } : { accountId: "acc" }) },
    apps: { publicLinkCreate, publicLinkRevoke },
    openConsentPage,
  };
  return { client: c as unknown as ShareLinkClient, publicLinkCreate, publicLinkRevoke, openConsentPage };
}

const passkey = () => ({}) as never;

describe("making the share link", () => {
  it("on an unbound session, makes it here with a passkey, as before", async () => {
    const c = client();
    const storage = memory();
    const core = coreShareLinks(c.client, passkey, { storage, confirm: vi.fn(), returnTo: () => RETURN });
    expect(await core.create(APP)).toEqual({ link: LINK, token: TOKEN });
    expect(c.publicLinkCreate).toHaveBeenCalledWith(
      { app: APP, label: SHARE_LINK_LABEL, ratePerMinute: SHARE_LINK_RATE },
      expect.objectContaining({ confirm: expect.any(Function) }),
    );
    expect(c.openConsentPage).not.toHaveBeenCalled();
    expect(storage.kv.size).toBe(0);
  });

  it("on a session bound to Sylence's frontend, opens the consent page after the handoff code", async () => {
    const c = client({ bound: true });
    const storage = memory();
    const confirm = vi.fn(async () => true);
    const core = coreShareLinks(c.client, passkey, { storage, confirm, returnTo: () => RETURN });
    expect(await core.create(APP)).toBe("consent");
    expect(c.publicLinkCreate).not.toHaveBeenCalled();
    expect(c.openConsentPage.mock.calls[0]![0]).toEqual({
      kind: "createPublicLink",
      subject: { app: APP, label: SHARE_LINK_LABEL, ratePerMinute: SHARE_LINK_RATE },
      returnTo: RETURN,
    });
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ code: "123456" }), "Turn on public sharing for this workspace");
    expect(shareConsentIntent(storage)).toEqual({ kind: "createPublicLink", app: APP });
  });

  it("goes to the consent page when the node refuses the route to a frontend session", async () => {
    const c = client({
      create: async () => {
        throw new CalimeroError(403, "FORBIDDEN", "a session opened on an app's frontend can use that app only; do this on the cluster's own page");
      },
    });
    const core = coreShareLinks(c.client, passkey, { storage: memory(), confirm: async () => true, returnTo: () => RETURN });
    expect(await core.create(APP)).toBe("consent");
    expect(c.openConsentPage).toHaveBeenCalledOnce();
  });

  it("keeps nothing when the person stays", async () => {
    const c = client({ bound: true });
    const storage = memory();
    const core = coreShareLinks(c.client, passkey, { storage, confirm: async () => false, returnTo: () => RETURN });
    expect(await core.create(APP)).toBe("stayed");
    expect(storage.kv.size).toBe(0);
  });

  it("says the node can't do it yet when it does not know the kind", async () => {
    const c = client({ bound: true });
    c.openConsentPage.mockRejectedValueOnce(
      new CalimeroError(400, "BAD_REQUEST", "unknown variant `createPublicLink`, expected one of `release`, `upgrade`"),
    );
    const storage = memory();
    const core = coreShareLinks(c.client, passkey, { storage, confirm: async () => true, returnTo: () => RETURN });
    const err = await core.create(APP).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConsentKindMissing);
    expect((err as Error).message).toBe("This node can't turn on public sharing yet.");
    expect(storage.kv.size).toBe(0);
  });

  it("revokes on the consent page by the link's key", async () => {
    const c = client({ bound: true });
    const storage = memory();
    const confirm = vi.fn(async () => true);
    const core = coreShareLinks(c.client, passkey, { storage, confirm, returnTo: () => RETURN });
    expect(await core.viaConsentPage()).toBe(true);
    expect(await core.revokeOnConsentPage(APP, LINK)).toBe("consent");
    expect(c.openConsentPage.mock.calls[0]![0]).toEqual({ kind: "revokePublicLink", subject: { app: APP, link: LINK }, returnTo: RETURN });
    expect(shareConsentIntent(storage)).toEqual({ kind: "revokePublicLink", app: APP, link: LINK });
  });
});

describe("coming back from the consent page", () => {
  function contract() {
    const setShareLink = vi.fn(async () => ({ enabled: true, token: TOKEN }));
    const clearShareLink = vi.fn(async () => LINK);
    const c = { setShareLink, clearShareLink } as unknown as ShareLinkContract;
    const act = <T,>(fn: (x: ShareLinkContract) => Promise<T>) => fn(c);
    return { act, setShareLink, clearShareLink };
  }
  function returned(result: unknown) {
    return { resumeConsent: vi.fn(async () => result) } as never as { resumeConsent: ReturnType<typeof vi.fn> };
  }
  function waiting(intent: object) {
    const storage = memory();
    storage.setItem(SHARE_CONSENT_KEY, JSON.stringify(intent));
    return storage;
  }

  it("records the approved link and its token in the workspace, as the passkey path does", async () => {
    const w = contract();
    const storage = waiting({ kind: "createPublicLink", app: APP });
    const back = returned({ requestId: "r1", kind: "createPublicLink", status: "approved", outcome: { link: LINK, token: TOKEN } });
    const r = await finishShareConsent(back as never, APP, w.act, storage);
    expect(w.setShareLink).toHaveBeenCalledWith({ link: LINK, token: TOKEN, expiresAt: "0" });
    expect(r).toMatchObject({ kind: "createPublicLink", done: true });
    expect(r?.message).toMatch(/Public sharing is on/);
    expect(storage.kv.size).toBe(0);
  });

  it("changes nothing when it was declined", async () => {
    const w = contract();
    const storage = waiting({ kind: "createPublicLink", app: APP });
    const back = returned({ requestId: "r1", kind: "createPublicLink", status: "declined" });
    const r = await finishShareConsent(back as never, APP, w.act, storage);
    expect(w.setShareLink).not.toHaveBeenCalled();
    expect(w.clearShareLink).not.toHaveBeenCalled();
    expect(r).toEqual({ kind: "createPublicLink", done: false, message: "Not approved. Public sharing stays off." });
  });

  it("clears the workspace's link once the revoke was approved", async () => {
    const w = contract();
    const storage = waiting({ kind: "revokePublicLink", app: APP, link: LINK });
    const back = returned({ requestId: "r1", kind: "revokePublicLink", status: "approved", outcome: { app: APP, link: LINK } });
    const r = await finishShareConsent(back as never, APP, w.act, storage);
    expect(w.clearShareLink).toHaveBeenCalledOnce();
    expect(r).toMatchObject({ kind: "revokePublicLink", done: true });
  });

  it("refuses a return this tab did not start", async () => {
    const w = contract();
    const storage = waiting({ kind: "createPublicLink", app: APP });
    const back = { resumeConsent: vi.fn(async () => Promise.reject(new CalimeroError(400, "CONSENT_NOT_STARTED", "no"))) };
    const r = await finishShareConsent(back as never, APP, w.act, storage);
    expect(r).toMatchObject({ done: false, message: "This approval did not come from a request made here. Nothing changed." });
    expect(w.setShareLink).not.toHaveBeenCalled();
  });

  it("does nothing, and asks nothing, without an approval waiting for this workspace", async () => {
    const w = contract();
    const back = returned(null);
    expect(await finishShareConsent(back as never, APP, w.act, memory())).toBeNull();
    const other = returned(null);
    expect(await finishShareConsent(other as never, APP, w.act, waiting({ kind: "createPublicLink", app: "another" }))).toBeNull();
    expect(back.resumeConsent).not.toHaveBeenCalled();
    expect(other.resumeConsent).not.toHaveBeenCalled();
  });
});

describe("coming back from the consent page", () => {
  it("sends this page with no fragment (core refuses one), and keeps the route in the intent", async () => {
    const c = client({ bound: true });
    const storage = memory();
    window.history.replaceState(null, "", "/#/w/app-sylence-1/m/aa11");
    const core = coreShareLinks(c.client, passkey, { storage, confirm: async () => true });
    expect(await core.create(APP)).toBe("consent");
    const sent = c.openConsentPage.mock.calls[0]![0] as { returnTo: string };
    expect(sent.returnTo).toBe(`${window.location.origin}/`);
    expect(sent.returnTo).not.toContain("#");
    expect(shareConsentIntent(storage)).toEqual({ kind: "createPublicLink", app: APP, route: "#/w/app-sylence-1/m/aa11" });
  });

  it("puts the route back when the page comes back without one, and leaves a route it has", () => {
    const storage = memory();
    storage.setItem(SHARE_CONSENT_KEY, JSON.stringify({ kind: "createPublicLink", app: APP, route: "#/w/app-sylence-1/m/aa11" }));
    const bare = { hash: "" };
    resumeShareConsentRoute(storage, bare);
    expect(bare.hash).toBe("#/w/app-sylence-1/m/aa11");
    const routed = { hash: "#/w/other" };
    resumeShareConsentRoute(storage, routed);
    expect(routed.hash).toBe("#/w/other");
    const nothing = { hash: "" };
    resumeShareConsentRoute(memory(), nothing);
    expect(nothing.hash).toBe("");
  });

  it("ignores a kept route that isn't one of the app's", () => {
    const storage = memory();
    storage.setItem(SHARE_CONSENT_KEY, JSON.stringify({ kind: "createPublicLink", app: APP, route: "javascript:alert(1)" }));
    expect(shareConsentIntent(storage)).toEqual({ kind: "createPublicLink", app: APP });
  });
});
