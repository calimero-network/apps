import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalimeroError, type CalimeroClient, type PasskeyProvider } from "@calimero-network/mero-js";
import type { KeyValueStorage, Target } from "@calimero-apps/connect";

import {
  ACCOUNT_PAGE_ASK_KEY,
  AccountPageClosed,
  captureAccountPageReturn,
  SignInToFinish,
} from "./accountPage";
import { knownAccountHere, resumeSignUpHere, signUpHere } from "./ceremony";
import { SignUpCancelled } from "./signUpFlow";
import { NATIVE_STORAGE_KEY } from "./native";

const TARGET: Target = { kind: "cloud", cluster: "eu-shared-1", minReleaseVersion: "2.0.0" };
const PAGE = "https://node-1.example.net/account/req-1";
const SESSION = { accountId: "acct-1", sessionToken: "s", refreshToken: "r", expiresAt: 9e12 };

function memory(): KeyValueStorage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

const passkey = () => ({ create: vi.fn(), get: vi.fn() }) as unknown as PasskeyProvider;

function fakeClient() {
  const client = {
    openAccountPage: vi.fn(async (_request: unknown, { navigate }: { navigate: (url: string) => void }) => {
      navigate(PAGE);
      return { requestId: "req-1", url: PAGE, expiresAt: 0 };
    }),
    finishAccountPage: vi.fn(async ({ href }: { href: string }) =>
      href.includes("cancelled=1")
        ? { status: "cancelled", requestId: "req-1" }
        : { status: "signedIn", mode: "signUp", session: SESSION, package: "p", nodeUrl: "", nodes: [] },
    ),
    signUp: vi.fn(async () => ({ accountId: "acct-old-node" })),
    signOut: vi.fn(async () => {}),
    useSession: vi.fn(),
    auth: { me: vi.fn(async () => ({ orgs: [{ orgId: "org-1" }] })) },
    orgs: { memberMetadata: vi.fn(async () => ({})) },
  };
  return client;
}
const as = (c: ReturnType<typeof fakeClient>) => c as unknown as CalimeroClient;

/** The window `window.open` answers. */
const popup = { closed: false, close: vi.fn(), location: { href: "about:blank" } };
const open = vi.fn(() => popup as unknown as Window | null);

beforeEach(() => {
  popup.closed = false;
  popup.close.mockClear();
  popup.location.href = "about:blank";
  open.mockReset().mockReturnValue(popup as unknown as Window);
  vi.stubGlobal("open", open);
  history.replaceState(null, "", "/1.0.0/?a=b#/doc/7");
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("signing up on a cluster", () => {
  it("opens the node's own page in the click, makes no passkey here, and uses the session it hands back", async () => {
    const client = fakeClient();
    const pk = passkey();
    const storage = memory();
    const made = signUpHere(as(client), TARGET, pk, {
      package: "com.calimero.test",
      name: " Ada ",
      invite: "tok",
      join: true,
      nameInOrg: true,
      storage,
    });
    // Before anything is awaited, or the browser blocks it.
    expect(open).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(popup.location.href).toBe(PAGE));
    expect(client.openAccountPage.mock.calls[0]?.[0]).toEqual({
      package: "com.calimero.test",
      returnTo: `${location.origin}/1.0.0/?a=b`,
      mode: "signUp",
      name: "Ada",
      invite: "tok",
    });
    popup.location.href = `${location.origin}/1.0.0/#state=req-1&box=sealed`;
    expect(await made).toEqual({ accountId: "acct-1", joined: { invite: "tok", org: "org-1" } });
    expect(client.orgs.memberMetadata).toHaveBeenCalledWith({ org: "org-1", account: "acct-1", metadata: { name: "Ada" } });
    expect(client.signUp).not.toHaveBeenCalled();
    expect(pk.create).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalled();
    expect(knownAccountHere(TARGET, storage)).toBe(true);
  });

  it("says how to go on when the window was closed, and is quiet when the person cancelled there or here", async () => {
    const options = { package: "com.calimero.test" };
    const closed = signUpHere(as(fakeClient()), TARGET, passkey(), options);
    await vi.waitFor(() => expect(popup.location.href).toBe(PAGE));
    popup.closed = true;
    await expect(closed).rejects.toBeInstanceOf(AccountPageClosed);

    popup.closed = false;
    const there = signUpHere(as(fakeClient()), TARGET, passkey(), options);
    popup.location.href = `${location.origin}/#state=req-1&cancelled=1`;
    await vi.waitFor(() => expect(popup.location.href).toBe(PAGE));
    popup.location.href = `${location.origin}/#state=req-1&cancelled=1`;
    await expect(there).rejects.toBeInstanceOf(SignUpCancelled);

    const aborter = new AbortController();
    const here = signUpHere(as(fakeClient()), TARGET, passkey(), { ...options, signal: aborter.signal });
    await vi.waitFor(() => expect(popup.location.href).toBe(PAGE));
    aborter.abort();
    await expect(here).rejects.toBeInstanceOf(SignUpCancelled);
  });

  it("makes the account here against a node too old to have the page", async () => {
    const client = fakeClient();
    client.openAccountPage.mockRejectedValueOnce(new CalimeroError(404, "HTTP_404", "not found"));
    expect((await signUpHere(as(client), TARGET, passkey(), { package: "com.calimero.test" })).accountId).toBe("acct-old-node");
    expect(popup.close).toHaveBeenCalled();
  });
});

describe("a tab that went to the node's page itself", () => {
  const ask = { requestId: "req-1", hash: "#/doc/7", invite: "tok", join: true, name: "Ada", nameInOrg: true };
  const comeBack = (fragment: string) => {
    sessionStorage.setItem(ACCOUNT_PAGE_ASK_KEY, JSON.stringify(ask));
    history.replaceState(null, "", `/1.0.0/#state=req-1&${fragment}`);
    captureAccountPageReturn();
  };

  it("goes there where the popup is blocked, remembering what it asked for", async () => {
    const assign = vi.fn();
    const win = { location: { origin: "https://app", pathname: "/", search: "", hash: "#x", assign }, open: () => null, addEventListener: vi.fn() };
    vi.resetModules();
    const { signUpOnNode } = await import("./accountPage");
    const { requestId, hash, ...asked } = ask;
    void signUpOnNode(as(fakeClient()), { ...asked, package: "com.calimero.test" }, win as unknown as Window);
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(PAGE));
    expect(JSON.parse(sessionStorage.getItem(ACCOUNT_PAGE_ASK_KEY) ?? "null")).toEqual({ ...ask, hash: "#x" });
    expect([requestId, hash]).toHaveLength(2);
  });

  it("comes back signed in, once, with the app's own fragment and what the invite joined", async () => {
    comeBack("box=sealed");
    expect(location.hash).toBe("#/doc/7");
    const [first, second] = [fakeClient(), fakeClient()];
    // React mounts an effect twice: both runs get the session.
    const both = await Promise.all([resumeSignUpHere(as(first), TARGET, memory()), resumeSignUpHere(as(second), TARGET, memory())]);
    for (const made of both) expect(made).toEqual({ accountId: "acct-1", joined: { invite: "tok", org: "org-1" } });
    expect(second.useSession).toHaveBeenCalledWith(SESSION);
    expect(await resumeSignUpHere(as(first), TARGET, memory())).toBeNull();
  });

  it("comes back signed out when the person cancelled, and ignores a return it did not ask for", async () => {
    comeBack("cancelled=1");
    expect(await resumeSignUpHere(as(fakeClient()), TARGET, memory())).toBeNull();
    history.replaceState(null, "", "/1.0.0/#state=other&box=sealed");
    captureAccountPageReturn();
    expect(location.hash).toBe("");
    expect(await resumeSignUpHere(as(fakeClient()), TARGET, memory())).toBeNull();
  });

  it("asks for one sign-in when a native app waits: the page's session is this browser's alone", async () => {
    const key = btoa(String.fromCharCode(4, ...new Array(64).fill(1))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    sessionStorage.setItem(NATIVE_STORAGE_KEY, JSON.stringify({ state: "s".repeat(16), key }));
    comeBack("box=sealed");
    const client = fakeClient();
    await expect(resumeSignUpHere(as(client), TARGET, memory())).rejects.toBeInstanceOf(SignInToFinish);
    expect(client.signOut).toHaveBeenCalled();
  });
});
