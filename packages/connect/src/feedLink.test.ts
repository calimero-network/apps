// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { appLabel } from "./appHost";
import { askForEmbed, offerEmbed } from "./embedLink";
import { askForForms, offerForms } from "./formsLink";
import { appOrigins } from "./pageLink";
import { FEED_PACKAGE, askForFeed, feedMethods, forgetFeeds, keepFeed, offerFeed, syncFeed, type FeedMethods, type MyFeedLink } from "./feedLink";

const FEED_ORIGIN = "https://feed.test";
const APP_ORIGIN = "https://chat.test";
const offer = { feed: "f1", code: "c1", org: "o1", account: "me" };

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

describe("showing something in a Docs document", () => {
  it("names the place, and hears what was picked", async () => {
    const { feed, app, popup, opener } = pair();
    const place = { docs: "d1", embed: "e1", org: "o1", document: "Plan" };
    const picked = vi.fn();
    offerEmbed(popup, [APP_ORIGIN], place, picked, new AbortController().signal, feed.win);
    const got = await askForEmbed(opener, [FEED_ORIGIN], 100, app.win);
    expect(got?.offer).toEqual(place);
    got?.done({ name: "Budget" });
    expect(picked).toHaveBeenCalledExactlyOnceWith({ name: "Budget" });
  });

  it("names a pasted address's place, and hears why nothing came of it", async () => {
    const { feed, app, popup, opener } = pair();
    const place = { docs: "d1", embed: "e1", org: "o1", document: "Plan", at: "book-1/s1/A1:B2" };
    const answered = vi.fn();
    offerEmbed(popup, [APP_ORIGIN], place, answered, new AbortController().signal, feed.win);
    const got = await askForEmbed(opener, [FEED_ORIGIN], 100, app.win);
    expect(got?.offer).toEqual(place);
    got?.done({ failed: "You can only view it." });
    expect(answered).toHaveBeenCalledExactlyOnceWith({ failed: "You can only view it." });
  });
});

describe("syncFeed", () => {
  const now = 1_000_000_000_000;
  const days = (n: number) => String(now + n * 86_400_000);
  const client = {
    apps: { get: async ({ app }: { app: string }) => ({ appId: app, grants: app === "secret" ? [{ kind: "team", team: "t1" }] : [{ kind: "org" }] }) },
  } as never;
  const link = { feed: "f1", code: "c1" };
  type Links = Record<string, MyFeedLink | null | Error>;
  /** Syncs `links`, which it changes as the app's contract would, and answers what was connected. */
  const run = async (links: Links, account = "me") => {
    const connectFeed = vi.fn<FeedMethods["connectFeed"]>(async (app, { feed, code }) => {
      links[app] = { feed, code, until: days(30) };
    });
    const methods: FeedMethods = {
      myFeed: async (app) => {
        const l = links[app];
        if (l instanceof Error) throw l;
        return l ?? null;
      },
      connectFeed,
      disconnectFeed: async () => undefined,
    };
    await syncFeed(client, methods, Object.keys(links).map((appId) => ({ appId, name: `#${appId}` })), { org: "o1", account, now });
    return connectFeed.mock.calls.map(([app, { feed, code, team }]) => [app, feed, code, team]);
  };
  beforeEach(() => localStorage.clear());

  it("connects what is new and renews what lapses soon, each with the team that gives access", async () => {
    const calls = await run({ old: { ...link, until: days(29) }, ending: { ...link, until: days(3) }, secret: null, down: new Error("offline") });
    expect(calls).toEqual([
      ["ending", "f1", "c1", null],
      ["secret", "f1", "c1", "t1"],
    ]);
  });

  it("connects each once when the page asks twice at once", async () => {
    keepFeed(offer);
    const links: Links = { a: null };
    expect((await Promise.all([run(links), run(links)])).flat()).toHaveLength(1);
  });

  it("connects by itself to the feed Hyperfeed named, and not for someone else", async () => {
    expect(await run({ a: null })).toEqual([]);
    keepFeed(offer);
    expect(await run({ a: null }, "another")).toEqual([]);
    // Nothing yet, then a first channel, whatever it sent to before.
    expect(await run({})).toEqual([]);
    expect(await run({ a: { feed: "gone", code: "x", until: days(29) }, b: null })).toEqual([
      ["a", "f1", "c1", null],
      ["b", "f1", "c1", null],
    ]);
  });

  it("does not bring back a feed that was turned off or replaced on another device", async () => {
    keepFeed(offer);
    const links: Links = { a: null };
    await run(links);
    links.a = { feed: "f2", code: "c2", until: days(29) };
    expect(await run({ ...links, b: null })).toEqual([["b", "f2", "c2", null]]);
    expect(await run({ a: null })).toEqual([]);
    expect(localStorage.length).toBe(0);
  });
});

describe("signing out", () => {
  it("leaves no feed's connect code in the browser, and nothing else touched", () => {
    localStorage.clear();
    localStorage.setItem("theme", "dark");
    keepFeed(offer);
    keepFeed({ ...offer, org: "o2" });
    forgetFeeds();
    expect(Object.keys(localStorage)).toEqual(["theme"]);
  });
});

describe("feedMethods", () => {
  it("calls one instance's own methods and runs `after` even when refused", async () => {
    const after = vi.fn();
    const connectFeed = vi.fn(async () => {
      throw new Error("refused");
    });
    const methods = feedMethods((app) => ({ myFeed: async () => ({ feed: app, code: "c", until: "1" }), connectFeed, disconnectFeed: async () => null }), after);
    expect(await methods.myFeed("app-1")).toMatchObject({ feed: "app-1" });
    const args = { feed: "f", code: "c", name: "n", team: null };
    await expect(methods.connectFeed("app-1", args)).rejects.toThrow("refused");
    expect(connectFeed).toHaveBeenCalledWith(args);
    expect(after).toHaveBeenCalledTimes(2);
  });
});
