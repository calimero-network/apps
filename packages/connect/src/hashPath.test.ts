// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { captureHashPath, fromHashPath } from "./hashPath";

const go = (address: string, prefix: string, base: string) => {
  window.history.replaceState(null, "", address);
  captureHashPath(prefix, base);
  return window.location.pathname + window.location.search + window.location.hash;
};

describe("a page named after the # of the front page", () => {
  it("opens under the release the cluster forwarded to, with its own fragment and the query kept", () => {
    expect(go("/1.2.0/#/app/w/f/g/d/d%2F1?b=b9", "/app/", "/1.2.0/")).toBe("/1.2.0/app/w/f/g/d/d%2F1#b=b9");
    expect(go("/1.2.0/?deployment=x#/share?v=1&d=a_-&k=b", "/share", "/1.2.0/")).toBe("/1.2.0/share?deployment=x#v=1&d=a_-&k=b");
  });

  it("leaves every other address alone", () => {
    for (const address of ["/1.2.0/", "/1.2.0/#connect-feed", "/1.2.0/#//evil.example/app/", "/1.2.0/teams#/app/w"]) {
      expect(go(address, "/app/", "/1.2.0/")).toBe(address);
    }
  });

  it("never leaves the site", () => {
    expect(fromHashPath(new URL("https://docs.hyperfeed.me/#//evil.example"), "/")?.origin).toBe("https://docs.hyperfeed.me");
  });
});
