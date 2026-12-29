import { describe, expect, it } from "vitest";
import { nodeBasename } from "./served";

describe("nodeBasename", () => {
  it("is the release's path on the app's own address, and the root on Hyperfeed's site, www included", () => {
    expect(nodeBasename(new URL("https://app.hyperfeed.me/1.2.0/settings"))).toBe("/1.2.0/");
    // The site shows the app's icons from here: `//app-icons/…` would name another host.
    for (const site of ["https://hyperfeed.me/", "https://www.hyperfeed.me/", "https://www.hyperfeed.me/apps/chat"]) {
      expect(nodeBasename(new URL(site))).toBe("/");
    }
  });
});
