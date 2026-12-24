// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { appLabel } from "./appHost";
import { askForForms, offerForms } from "./formsLink";
import { appOrigins } from "./pageLink";
import { FEED_PACKAGE, askForFeed, offerFeed, syncFeed, type FeedMethods, type MyFeedLink } from "./feedLink";

const FEED_ORIGIN = "https://feed.test";
const APP_ORIGIN = "https://chat.test";
const offer = { feed: "f1", code: "c1", org: "o1", name: "Mine" };

/** Two windows that deliver messages as a browser does: only to the origin named. */
function pair(feedOrigin = FEED_ORIGIN) {
  const make = (origin: string) => {
    const hear = new Set<(e: MessageEvent) => void>();
    return {
      origin,
      hear,
      win: {
        addEventListener: (_: string, f: (e: MessageEvent) => void) => hear.add(f),
        removeEventListener: (_: string, f: (e: MessageEvent) => void) => hear.delete(f),
      } as unknown as Window,
    };
  };
  const feed = make(feedOrigin);
  const app = make(APP_ORIGIN);
  // What each side holds of the other.
  const popup = { postMessage: vi.fn() } as unknown as Window;
  const opener = { postMessage: vi.fn() } as unknown as Window;
  vi.mocked(popup.postMessage).mockImplementation(((data: unknown, to: string) => {
    if (to === app.origin) app.hear.forEach((f) => f({ data, origin: feed.origin, source: opener } as MessageEvent));
  }) as never);
  vi.mocked(opener.postMessage).mockImplementation(((data: unknown, to: string) => {
    if (to === feed.origin) feed.hear.forEach((f) => f({ data, origin: app.origin, source: popup } as MessageEvent));
  }) as never);
  return { feed, app, popup, opener };
}

describe("handing a feed to an app", () => {
  it("reaches the app from Hyperfeed's own page, and says when it is done", async () => {
    const { feed, app, popup, opener } = pair();
    const done = vi.fn();
    offerFeed(popup, [APP_ORIGIN], offer, done, new AbortController().signal, feed.win);
    const got = await askForFeed(opener, [FEED_ORIGIN], 100, app.win);
    expect(got?.offer).toEqual(offer);
    got?.done(3);
    expect(done).toHaveBeenCalledWith(3);
  });

  it("is refused from any other page, whatever it says", async () => {
    // A look-alike opens the app and offers a feed of its own.
    const { feed, app, popup, opener } = pair("https://evil.test");
    offerFeed(popup, [APP_ORIGIN], offer, vi.fn(), new AbortController().signal, feed.win);
    const asked = askForFeed(opener, [FEED_ORIGIN], 30, app.win);
    popup.postMessage({ type: "calimero:feed-offer", ...offer }, APP_ORIGIN);
    expect(await asked).toBeNull();
  });

  it("does not give the feed's code to a page that is not the app's", () => {
    const { feed, popup } = pair();
    offerFeed(popup, ["https://other-app.test"], offer, vi.fn(), new AbortController().signal, feed.win);
    feed.hear.forEach((f) => f({ data: { type: "calimero:feed-hello" }, origin: APP_ORIGIN, source: popup } as MessageEvent));
    expect(popup.postMessage).not.toHaveBeenCalled();
  });

  it("trusts Hyperfeed where the cluster serves it, and a development origin only off a cluster", () => {
    const page = `https://${appLabel("com.calimero.chat")}.apps.calimero.network/1.0.0/`;
    const dev = { [FEED_PACKAGE]: "http://localhost:5180" };
    expect(appOrigins(FEED_PACKAGE, page, null, dev)).toEqual([`https://${appLabel(FEED_PACKAGE)}.apps.calimero.network`]);
    expect(appOrigins(FEED_PACKAGE, "http://localhost:3000/", null, dev)).toEqual(["http://localhost:5180"]);
  });
});

describe("handing a Forms workspace to CRM", () => {
  const workspace = { app: "forms-1", name: "Marketing", org: "o1", form: "Contact" };
  it("answers with the pipeline and the stage, and not with half a choice", async () => {
    const { feed, app, popup, opener } = pair();
    const chosen = vi.fn();
    offerForms(popup, [APP_ORIGIN], workspace, chosen, new AbortController().signal, feed.win);
    const got = await askForForms(opener, [FEED_ORIGIN], 100, app.win);
    expect(got?.offer).toEqual(workspace);
    got?.done({ pipeline: "crm-1", pipelineName: "Sales" });
    expect(chosen).not.toHaveBeenCalled();
    const choice = { pipeline: "crm-1", pipelineName: "Sales", stage: "lead", stageName: "Lead in" };
    got?.done(choice);
    expect(chosen).toHaveBeenCalledWith(choice);
  });
});

describe("syncFeed", () => {
  const now = 1_000_000_000_000;
  const days = (n: number) => String(now + n * 86_400_000);
  const client = {
    apps: { get: async ({ app }: { app: string }) => ({ appId: app, grants: app === "secret" ? [{ kind: "team", team: "t1" }] : [{ kind: "org" }] }) },
  } as never;
  const run = async (links: Record<string, MyFeedLink | null | Error>) => {
    const connectFeed = vi.fn<FeedMethods["connectFeed"]>(async () => undefined);
    const methods: FeedMethods = {
      myFeed: async (app) => {
        const l = links[app];
        if (l instanceof Error) throw l;
        return l ?? null;
      },
      connectFeed,
      disconnectFeed: async () => undefined,
    };
    await syncFeed(client, methods, Object.keys(links).map((appId) => ({ appId, name: `#${appId}` })), now);
    return connectFeed.mock.calls;
  };

  it("connects what is new and renews what lapses soon, each with the team that gives access", async () => {
    const link = { feed: "f1", code: "c1" };
    const calls = await run({ old: { ...link, until: days(29) }, ending: { ...link, until: days(3) }, secret: null, down: new Error("offline") });
    expect(calls).toEqual([
      ["ending", { ...link, name: "#ending", team: null }],
      ["secret", { ...link, name: "#secret", team: "t1" }],
    ]);
  });

  it("does nothing for someone who connected no feed", async () => {
    expect(await run({ a: null, b: null })).toEqual([]);
  });
});
