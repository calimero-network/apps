// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FEED_CONNECT_KEY } from "@calimero-apps/connect";
import { FeedConnect, FeedConnectSignIn, useFeedConnectPending } from "./FeedConnect";

const ORIGIN = "http://feed.test";
const env = { VITE_CALIMERO_APP_ORIGINS: JSON.stringify({ "com.calimero.hyperfeed": ORIGIN }) };

beforeEach(() => sessionStorage.setItem(FEED_CONNECT_KEY, "1"));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function Page() {
  const [pending, notNow] = useFeedConnectPending();
  return pending ? (
    <FeedConnectSignIn appName="Issues" onNotNow={notNow}>
      <button>Sign in with passkey</button>
    </FeedConnectSignIn>
  ) : (
    <p>Front page</p>
  );
}

describe("a tab Hyperfeed opened, with nobody signed in", () => {
  it("says why it is open instead of showing the front page, until turned down", () => {
    render(<Page />);
    expect(screen.getByRole("heading", { name: "Connect Issues to Hyperfeed" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in with passkey" })).toBeTruthy();
    expect(screen.queryByText("Front page")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.getByText("Front page")).toBeTruthy();
    expect(sessionStorage.getItem(FEED_CONNECT_KEY)).toBeNull();
  });
});

describe("once connected", () => {
  it("closes the tab, back onto Hyperfeed", async () => {
    const opener = { postMessage: vi.fn() };
    Object.defineProperty(window, "opener", { configurable: true, value: opener });
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const client = { apps: { get: async () => ({ app: "b", grants: [] }) } } as never;
    const methods = { myFeed: async () => null, connectFeed: async () => null, disconnectFeed: async () => null };
    render(<FeedConnect client={client} target={null} appName="Issues" noun={["project", "projects"]} sources={async () => [{ appId: "b", name: "Web" }]} methods={methods} env={env} />);
    window.dispatchEvent(
      new MessageEvent("message", { origin: ORIGIN, source: opener as never, data: { type: "calimero:feed-offer", feed: "f", code: "c", org: "o", name: "My feed" } }),
    );
    fireEvent.click(await screen.findByTestId("feed-connect-confirm"));
    fireEvent.click(await screen.findByRole("button", { name: "Back to Hyperfeed" }));
    expect(close).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(FEED_CONNECT_KEY)).toBeNull();
  });
});
