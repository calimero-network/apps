import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalimeroError, type CalimeroClient, type PasskeyProvider } from "@calimero-network/mero-js";
import type { Target } from "@calimero-apps/connect";

import { ACCOUNT_PAGE_ASK_KEY, captureAccountPageReturn } from "./accountPage";
import { resumeSignUpHere, signInHere } from "./ceremony";
import { b64url, NATIVE_STORAGE_KEY } from "./native";
import { askToBeOpened, openAsked, stopOpening } from "./openApps";

const TARGET: Target = { kind: "cloud", cluster: "eu-shared-1", minReleaseVersion: "2.0.0" };
const SESSION = { accountId: "acct-1", sessionToken: "s", refreshToken: "r", expiresAt: 9e12 };
const CHAT = "https://chat.hyperfeed.me";

function fake() {
  const client = {
    session: SESSION as typeof SESSION | undefined,
    transport: {
      holder: { publicKey: async () => "holder", prove: vi.fn(async (token: string) => ({ at: 1, signature: `sig:${token}` })) } as object | undefined,
      refresh: vi.fn(async () => ({ ...SESSION, refreshToken: "r2" })),
      json: vi.fn(async () => ({ redirect: `${CHAT}/1.0.0/#state=1.a&box=b` })),
    },
    auth: {
      loginBegin: vi.fn(async (_body: object) => ({ challengeId: "c", options: { challenge: "AAAA", rpId: "hyperfeed.me" } })),
      loginFinish: vi.fn(async () => SESSION),
      refresh: vi.fn(async (_body: object) => ({ ...SESSION, refreshToken: "r3" })),
      me: vi.fn(async () => ({ orgs: [] })),
    },
    signIn: vi.fn(async () => ({ accountId: "acct-1" })),
    useHolder: vi.fn(() => void (client.transport.holder = undefined)),
    useSession: vi.fn(),
    openAccountPage: vi.fn(async (_r: object, o: { navigate: (url: string) => void }) => {
      o.navigate("https://node/account/1.a");
      return { requestId: "1.a" };
    }),
    finishAccountPage: vi.fn(async () => ({ status: "signedIn", session: SESSION })),
  };
  return client;
}
const as = (c: ReturnType<typeof fake>) => c as unknown as CalimeroClient;
const passkey = () => ({ create: vi.fn(), get: vi.fn(async () => ({ credentialId: "p" })) }) as unknown as PasskeyProvider;

beforeEach(() => history.replaceState(null, "", "/1.0.0/deals"));
afterEach(() => sessionStorage.clear());

describe("signing in to Hyperfeed", () => {
  it("has the passkey approve the apps it may open, in one prompt", async () => {
    const client = fake();
    const pk = passkey();
    await signInHere(as(client), TARGET, pk, undefined, { opens: ["com.calimero.chat"] });
    expect(client.auth.loginBegin.mock.calls[0]?.[0]).toMatchObject({ holderKey: "holder", opens: ["com.calimero.chat"] });
    expect(pk.get).toHaveBeenCalledTimes(1);
    expect(client.signIn).not.toHaveBeenCalled();
    expect(client.useSession).toHaveBeenCalledWith(SESSION);
  });

  it("signs in as before on a cluster that cannot, with nothing asked twice", async () => {
    const client = fake();
    client.auth.loginBegin.mockRejectedValue(new CalimeroError(409, "FEATURE_NOT_ACTIVE", "not yet"));
    const pk = passkey();
    await signInHere(as(client), TARGET, pk, undefined, { opens: ["com.calimero.chat"] });
    expect(client.signIn).toHaveBeenCalledTimes(1);
    expect(pk.get).not.toHaveBeenCalled();
  });

  it("never approves opening apps for a phone app's session", async () => {
    sessionStorage.setItem(NATIVE_STORAGE_KEY, JSON.stringify({ state: "s".repeat(22), key: b64url(new Uint8Array(65).fill(4)) }));
    const client = fake();
    await signInHere(as(client), TARGET, passkey(), undefined, { opens: ["com.calimero.chat"] });
    // Its session is bound to no key of this browser, and only a bound session opens apps.
    expect(client.auth.loginBegin).not.toHaveBeenCalled();
    expect(client.signIn).toHaveBeenCalledTimes(1);
  });
});

describe("an app opened signed out", () => {
  it("asks to be opened, and comes back signed in at the page it was on", async () => {
    const client = fake();
    expect(await askToBeOpened(as(client), "com.calimero.mero-crm", new URL("/1.0.0/deals/7#notes", location.origin))).toBe("1.a");
    expect(client.openAccountPage.mock.calls[0]?.[0]).toEqual({
      package: "com.calimero.mero-crm",
      returnTo: `${location.origin}/1.0.0/deals/7`,
      mode: "signIn",
    });
    history.replaceState(null, "", "/1.0.0/deals/7#state=1.a&box=b");
    captureAccountPageReturn();
    expect(location.pathname + location.hash).toBe("/1.0.0/deals/7#notes");
    expect(await resumeSignUpHere(as(client), TARGET)).toEqual({ accountId: "acct-1", joined: null });
  });

  it("is told the person's feed by Hyperfeed, and by nothing but the answer to its own request", async () => {
    const feed = { feed: "f1", code: "c1", org: "o1", account: "acct-1" };
    const client = fake();
    client.transport.json.mockResolvedValue({ redirect: `${location.origin}/1.0.0/deals#state=1.a&box=b` });
    const back = await openAsked(as(client), "1.a", location.origin, feed);
    const arrive = () => {
      history.replaceState(null, "", back!);
      captureAccountPageReturn();
    };
    arrive();
    expect(localStorage.getItem("calimero:feed:o1")).toBeNull();
    await askToBeOpened(as(client), "com.calimero.mero-crm", new URL("/1.0.0/deals", location.origin));
    arrive();
    expect(JSON.parse(localStorage.getItem("calimero:feed:o1")!)).toEqual(feed);
    expect(location.hash).toBe("");
    localStorage.clear();
  });

  it("goes on without a request where the node has none", async () => {
    const client = fake();
    client.openAccountPage.mockRejectedValue(new CalimeroError(404, "NOT_FOUND", "no"));
    expect(await askToBeOpened(as(client), "p", new URL(location.href))).toBeNull();
    expect(sessionStorage.getItem(ACCOUNT_PAGE_ASK_KEY)).toBeNull();
  });
});

describe("Hyperfeed opening an app", () => {
  it("answers its request with the current token and this browser's proof", async () => {
    const client = fake();
    expect(await openAsked(as(client), "1.a", CHAT)).toBe(`${CHAT}/1.0.0/#state=1.a&box=b`);
    expect(client.transport.json).toHaveBeenCalledWith("POST", "account/requests/1.a/open", {
      body: { refreshToken: "r2", holderProof: { at: 1, signature: "sig:r2" } },
    });
  });

  it("goes nowhere but to the app, and nowhere when refused", async () => {
    const client = fake();
    expect(await openAsked(as(client), "1.a", "https://crm.hyperfeed.me")).toBeNull();
    client.transport.json.mockRejectedValue(new CalimeroError(403, "APP_NOT_APPROVED", "no"));
    expect(await openAsked(as(client), "1.a", CHAT)).toBeNull();
  });

  it("stops when turned off", async () => {
    const client = fake();
    await stopOpening(as(client));
    expect(client.auth.refresh).toHaveBeenCalledWith(expect.objectContaining({ opens: [] }));
    expect(client.useSession).toHaveBeenCalledWith(expect.objectContaining({ refreshToken: "r3" }));
  });
});
