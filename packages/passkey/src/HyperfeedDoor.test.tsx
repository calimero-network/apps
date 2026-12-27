import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appLabel, FEED_PACKAGE, type Target } from "@calimero-apps/connect";
import { captureSignInAsk, takeSignInAsk } from "./askSignIn";
import { HyperfeedDoor, hyperfeedDoor, type HyperfeedDoorProps } from "./HyperfeedDoor";
import { leave, noteSignedOut } from "./leaving";

const PKG = "com.calimero.mero-crm";
const TARGET = { kind: "local" } as unknown as Target;
const FEED = "http://localhost:5173";
const ENV = { VITE_CALIMERO_APP_ORIGINS: JSON.stringify({ [FEED_PACKAGE]: FEED }) };

const open = (over: Partial<HyperfeedDoorProps> = {}) => {
  const go = vi.fn();
  const onSignIn = vi.fn();
  const props = { name: "CRM", package: PKG, status: "signed-out", target: TARGET, env: ENV, go, onSignIn, ...over } as HyperfeedDoorProps;
  const view = render(<HyperfeedDoor {...props} />, { wrapper: StrictMode });
  return { go, onSignIn, again: (next: Partial<HyperfeedDoorProps>) => view.rerender(<HyperfeedDoor {...props} {...next} />) };
};
const CLOUD = { kind: "cloud", cluster: "c" } as unknown as Target;
const asked = (url: string) => new URLSearchParams(new URL(url).hash.slice(1));

describe("an app opened signed out", () => {
  afterEach(() => {
    cleanup();
    takeSignInAsk();
    sessionStorage.clear();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("goes to Hyperfeed once, saying which app and page to come back to", async () => {
    window.history.replaceState(null, "", "/1.2.3/app/deals/42?tab=notes");
    const { go } = open();
    await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    const url = go.mock.calls[0]![0] as string;
    expect(url.startsWith(`${FEED}/#`)).toBe(true);
    expect(Object.fromEntries(asked(url))).toEqual({ open: PKG, at: "/app/deals/42?tab=notes" });
  });

  it("finds Hyperfeed on the cluster the page is served from", () => {
    const href = `https://${appLabel(PKG)}.apps.example.org/1.2.3/`;
    expect(new URL(hyperfeedDoor(TARGET, PKG, "/", undefined, href)!).origin).toBe(`https://${appLabel(FEED_PACKAGE)}.apps.example.org`);
  });

  it("waits for the session: nothing while connecting, nothing signed in", async () => {
    const { go, again } = open({ status: "connecting", target: null });
    expect(go).not.toHaveBeenCalled();
    expect(screen.queryByTestId("hyperfeed-door")).toBeNull();
    again({ status: "signed-in" });
    expect(go).not.toHaveBeenCalled();
    again({ status: "signed-out", target: TARGET });
    await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(1));
  });

  it("stays when Hyperfeed sent them here to sign in, and offers both ways after", async () => {
    window.history.replaceState(null, "", "/#sign-in");
    captureSignInAsk();
    const { go, onSignIn } = open({ signingIn: true });
    expect(go).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onSignIn).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue with Hyperfeed" }));
    await vi.waitFor(() => expect(go).toHaveBeenCalled());
    expect(asked(go.mock.calls[0]![0] as string).get("open")).toBe(PKG);
  });

  it("brings a request of its own, for Hyperfeed to open it with no second prompt", async () => {
    window.history.replaceState(null, "", "/1.2.3/app/deals/42?tab=notes");
    const openAccountPage = vi.fn(async () => ({ requestId: "1.a" }));
    const { go } = open({ target: CLOUD, client: { openAccountPage } as unknown as HyperfeedDoorProps["client"] });
    await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(asked(go.mock.calls[0]![0] as string).get("request")).toBe("1.a");
    expect(openAccountPage).toHaveBeenCalledWith(
      { package: PKG, returnTo: `${window.location.origin}/1.2.3/app/deals/42?tab=notes`, mode: "signIn" },
      expect.anything(),
    );
  });

  it("does not leave when they close the sign-in they opened", () => {
    const { go, again } = open({ signingIn: true });
    again({ signingIn: false });
    expect(go).not.toHaveBeenCalled();
  });

  it("goes to Hyperfeed itself after signing out, not back to a prompt", async () => {
    noteSignedOut();
    const { go } = open();
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith(`${FEED}/`));
  });

  it("signs in here on a cluster that has no Hyperfeed, whether they came in or signed out", async () => {
    for (const out of [false, true]) {
      if (out) noteSignedOut();
      const openAccountPage = vi.fn(async (_: object) => Promise.reject(new Error("404 NOT_FOUND: no such package")));
      const { go, onSignIn } = open({ target: CLOUD, client: { openAccountPage } as unknown as HyperfeedDoorProps["client"] });
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
      expect(onSignIn).toHaveBeenCalled();
      expect(openAccountPage.mock.calls).toEqual([[{ package: FEED_PACKAGE, returnTo: `${FEED}/`, mode: "signIn" }, expect.anything()]]);
      expect(go).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Continue with Hyperfeed" })).toBeNull();
      cleanup();
    }
  });

  it("offers to sign in here once Hyperfeed did not send them back, as one too old to does not", async () => {
    const first = open();
    await vi.waitFor(() => expect(first.go).toHaveBeenCalled());
    cleanup();
    const { go, again } = open();
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(go).not.toHaveBeenCalled();
    // Signed in since: the next time starts over.
    again({ status: "signed-in" });
    cleanup();
    const third = open();
    await vi.waitFor(() => expect(third.go).toHaveBeenCalled());
  });

  it("stays to say a sign-out did not reach the cluster, and asks it again", async () => {
    const session = { accountId: "a" };
    const signOut = vi.fn(async () => {});
    signOut.mockRejectedValueOnce(new Error("offline"));
    const client = { session, signOut, useSession: vi.fn() };
    const forget = vi.fn();
    leave(client as never, forget);
    expect(forget).toHaveBeenCalledTimes(1);
    const { go } = open();
    expect((await screen.findByRole("alert")).textContent).toContain("did not confirm");
    expect(go).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign out again" })));
    expect(client.useSession).toHaveBeenCalledWith(session);
    expect(signOut).toHaveBeenCalledTimes(2);
    expect(forget).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("signs in here where there is no Hyperfeed beside it", () => {
    const { go } = open({ env: {} });
    expect(go).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue with Hyperfeed" })).toBeNull();
  });
});
