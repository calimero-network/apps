import { beforeEach, describe, expect, it, vi } from "vitest";
import { APP_CONSENT_INTENT_KEY, appConsentIntent } from "@calimero-apps/connect";

import { deleteWorkspaceOrg, finishWorkspaceDeletion, pendingWorkspaceDeletion, workspaceDeletion, type DeletionClient } from "./manage";

const PKG = "com.calimero.sylence";
const SOURCE = { package: PKG };
const WS = { appId: "a1", org: "o1" };

/** A client as a session sees it: bound to Sylence (or not), in `o1` as `role`, with these instances and teams. */
function client({
  bound = PKG as string | null,
  role = "owner",
  apps = [{ appId: "a1", org: "o1" }] as { appId: string; org: string }[],
  mode = "standalone" as string,
  teams = { t1: { metadata: { app: { package: PKG } } } } as Record<string, unknown>,
} = {}) {
  const get = vi.fn(async () => ({ orgId: "o1", mode, teams }));
  const c = {
    session: { accountId: "acc" },
    auth: { me: async () => ({ app: bound, orgs: [{ orgId: "o1", name: "Product team", role }] }) },
    apps: { list: vi.fn(async () => ({ apps: apps.map((a) => ({ ...a, name: a.appId, owner: "acc", package: PKG })) })) },
    orgs: { get },
  };
  return c as unknown as DeletionClient & typeof c;
}

beforeEach(() => sessionStorage.clear());

describe("how a workspace is deleted from here", () => {
  it("unbound (a dev node's origin): the direct DELETE /apps", async () => {
    expect(await workspaceDeletion(client({ bound: null }), SOURCE, WS)).toEqual({ how: "direct" });
  });

  it("bound, its owner, and the org holds this one instance: the org goes with it", async () => {
    expect(await workspaceDeletion(client(), SOURCE, WS)).toEqual({ how: "org", org: "o1", orgName: "Product team" });
  });

  it("bound, not the org's owner: not from here", async () => {
    const c = client({ role: "admin" });
    expect(await workspaceDeletion(c, SOURCE, WS)).toEqual({ how: "elsewhere", why: "notOwner", org: "o1", orgName: "Product team" });
    expect(c.orgs.get).not.toHaveBeenCalled();
  });

  it("bound, another Sylence workspace in the org: shared", async () => {
    const c = client({ apps: [{ appId: "a1", org: "o1" }, { appId: "a2", org: "o1" }, { appId: "a3", org: "o2" }] });
    expect(await workspaceDeletion(c, SOURCE, WS)).toMatchObject({ how: "elsewhere", why: "shared" });
  });

  it("bound, another app's team in the org, or an org that keeps its apps apart: shared", async () => {
    const other = client({ teams: { t1: { metadata: { app: { package: PKG } } }, t2: { metadata: { app: { package: "com.calimero.chat" } } } } });
    expect(await workspaceDeletion(other, SOURCE, WS)).toMatchObject({ how: "elsewhere", why: "shared" });
    expect(await workspaceDeletion(client({ mode: "shared" }), SOURCE, WS)).toMatchObject({ how: "elsewhere", why: "shared" });
    // A sub-team of Sylence's, or a team without an app, is not another app.
    const own = client({ teams: { t1: { metadata: { app: { package: PKG } } }, t3: { parent: "t1", metadata: { app: { package: "x" } } }, t4: {} } });
    expect(await workspaceDeletion(own, SOURCE, WS)).toMatchObject({ how: "org" });
  });

  it("bound, a workspace with no organization: not from here", async () => {
    expect(await workspaceDeletion(client(), SOURCE, { appId: "a1", org: null })).toMatchObject({ how: "elsewhere", why: "noOrg" });
  });
});

describe("deleting through the consent page", () => {
  it("asks the node to delete the org, keeping what to say on return", async () => {
    const openConsentPage = vi.fn(async (_r: unknown, o: { confirm: (s: unknown) => Promise<boolean> }) => {
      await o.confirm({ requestId: "r", url: "https://node/consent/r", code: "ABC-DEF" });
      return { requestId: "r", url: "https://node/consent/r", code: "ABC-DEF" };
    });
    await deleteWorkspaceOrg(
      { openConsentPage } as never,
      { appId: "a1", name: "Standup" },
      { org: "o1", orgName: "Product team" },
      { returnTo: "https://sylence.example/0.0.7/", confirm: () => true, navigate: () => undefined },
    );
    expect(openConsentPage.mock.calls[0]?.[0]).toEqual({ kind: "deleteOrg", subject: { org: "o1" }, returnTo: "https://sylence.example/0.0.7/" });
    expect(appConsentIntent()).toEqual({ kind: "deleteOrg", org: "o1", data: { appId: "a1", name: "Standup", orgName: "Product team" } });
    expect(pendingWorkspaceDeletion()).toBe(true);
  });

  const back = (result: unknown) => ({ resumeConsent: vi.fn(async () => result as never) });
  const keep = () =>
    sessionStorage.setItem(
      APP_CONSENT_INTENT_KEY,
      JSON.stringify({ kind: "deleteOrg", org: "o1", data: { appId: "a1", name: "Standup", orgName: "Product team" } }),
    );

  it("on return, approved: says the workspace and its organization were deleted", async () => {
    keep();
    const r = await finishWorkspaceDeletion(back({ requestId: "r", kind: "deleteOrg", status: "approved", outcome: { apps: ["a1"] } }));
    expect(r).toEqual({ approved: true, appId: "a1", message: "“Standup” and its organization “Product team” were deleted." });
    expect(pendingWorkspaceDeletion()).toBe(false);
  });

  it("on return, declined: nothing deleted", async () => {
    keep();
    const r = await finishWorkspaceDeletion(back({ requestId: "r", kind: "deleteOrg", status: "declined" }));
    expect(r).toMatchObject({ approved: false, appId: "a1", message: "Not approved. Standup was not deleted." });
  });

  it("a return this tab did not start deletes nothing; no deletion waiting answers null", async () => {
    keep();
    const refused = { resumeConsent: vi.fn(async (): Promise<never> => Promise.reject(new Error("not ours"))) };
    expect(await finishWorkspaceDeletion(refused)).toMatchObject({ approved: false, appId: null });
    const idle = back(null);
    expect(await finishWorkspaceDeletion(idle)).toBeNull();
    expect(idle.resumeConsent).not.toHaveBeenCalled();
  });

  it("is asked once per client (a remount does not ask the node again)", async () => {
    keep();
    const c = back({ requestId: "r", kind: "deleteOrg", status: "approved", outcome: { apps: ["a1"] } });
    const [x, y] = await Promise.all([finishWorkspaceDeletion(c), finishWorkspaceDeletion(c)]);
    expect(x).toBe(y);
    expect(c.resumeConsent).toHaveBeenCalledTimes(1);
  });
});
