// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { FEED_CONNECT_KEY, type FeedSource, type MyFeedLink } from "@calimero-apps/connect";
import { FeedConnect, useFeedSync } from "./FeedConnect";

const ORIGIN = "http://feed.test";
const env = { VITE_CALIMERO_APP_ORIGINS: JSON.stringify({ "com.calimero.hyperfeed": ORIGIN }) };
const opener = { postMessage: vi.fn() };
const links: Record<string, MyFeedLink> = {};
let have: FeedSource[] = [];
const app = {
  client: { session: { accountId: "me" }, apps: { get: async () => ({ app: "b", grants: [] }) } } as never,
  sources: async () => have,
  methods: {
    myFeed: async (id: string) => links[id] ?? null,
    connectFeed: vi.fn(async (id: string, { feed, code }: { feed: string; code: string }) => {
      links[id] = { feed, code, until: String(Date.now() + 30 * 86_400_000) };
    }),
    disconnectFeed: async () => null,
  },
};

function Page({ org }: { org: string | null }) {
  useFeedSync(app, org);
  return <FeedConnect {...app} target={null} env={env} />;
}

const offerFrom = (account: string) =>
  act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", { origin: ORIGIN, source: opener as never, data: { type: "calimero:feed-offer", feed: "f", code: "c", org: "o", account } }),
    );
    await new Promise((r) => setTimeout(r, 0));
  });

beforeEach(() => {
  sessionStorage.setItem(FEED_CONNECT_KEY, "1");
  Object.defineProperty(window, "opener", { configurable: true, value: opener });
  have = [{ appId: "b", name: "Web" }];
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  for (const id of Object.keys(links)) delete links[id];
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("a tab Hyperfeed opened", () => {
  it("connects by itself, with nothing to confirm", async () => {
    const { container } = render(<Page org={null} />);
    await offerFrom("me");
    expect(app.methods.connectFeed).toHaveBeenCalledExactlyOnceWith("b", { feed: "f", code: "c", name: "Web", team: null });
    expect(opener.postMessage).toHaveBeenLastCalledWith({ type: "calimero:feed-done", connected: 1 }, ORIGIN);
    expect(container.innerHTML).toBe("");
    expect(sessionStorage.getItem(FEED_CONNECT_KEY)).toBeNull();
  });

  it("sends nothing to the feed of someone else signed in to Hyperfeed", async () => {
    render(<Page org="o" />);
    await offerFrom("another");
    expect(app.methods.connectFeed).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });
});

it("connects the first board they make later, when they come back to the tab", async () => {
  have = [];
  render(<Page org="o" />);
  await offerFrom("me");
  expect(app.methods.connectFeed).not.toHaveBeenCalled();
  have = [{ appId: "new", name: "First" }];
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(links.new?.feed).toBe("f");
  vi.restoreAllMocks();
});
