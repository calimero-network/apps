import { describe, expect, it } from "vitest";
import {
  MAX_EMBED_SITES,
  embedSiteProblem,
  embedSitesProblem,
  embedSitesUnsupported,
  framesFromPackage,
  hostPin,
  listedSites,
  normalizeSite,
  packageFrameDesk,
  parentPin,
  siteListed,
  sitesOf,
} from "./embedSites";

describe("a desk's websites, checked as the node checks them", () => {
  // core: crates/control-plane/src/system/tests/apps.rs, the refusals of `embed_sites_refusal`.
  it.each([
    ["*"],
    ["https://*"],
    ["http://shop.example.com"],
    ["https://shop.example.com:8443"],
    ["https://shop.example.com/page"],
    ["https://Shop.example.com"],
    ["https://localhost"],
    ["https://10.0.0.1"],
    ["https://-shop.example.com"],
    ["https://shop..example.com"],
    ["https://shop.*.example.com"],
    [`https://${"a".repeat(64)}.example.com`],
  ])("refuses %s", (site) => {
    expect(embedSiteProblem(site)).not.toBeNull();
  });

  it.each([["https://shop.example.com"], ["https://*.example.com"], ["https://example.co"], ["https://a-b.example.com"]])("takes %s", (site) => {
    expect(embedSiteProblem(site)).toBeNull();
  });

  it("takes plain-HTTP loopback only where asked (the devserver)", () => {
    expect(embedSiteProblem("http://127.0.0.1:8080")).not.toBeNull();
    expect(embedSiteProblem("http://127.0.0.1:8080", { loopback: true })).toBeNull();
    expect(embedSiteProblem("http://localhost:5173", { loopback: true })).toBeNull();
    expect(embedSiteProblem("http://shop.example.com", { loopback: true })).not.toBeNull();
  });

  it("refuses a list over 16, or naming a site twice", () => {
    const most = Array.from({ length: MAX_EMBED_SITES }, (_, i) => `https://s${i}.example.com`);
    expect(embedSitesProblem(most)).toBeNull();
    expect(embedSitesProblem([...most, "https://one-more.example.com"])?.site).toBeNull();
    expect(embedSitesProblem(["https://a.example.com", "https://a.example.com"])?.message).toMatch(/twice/);
    expect(embedSitesProblem(["https://a.example.com", "*"])).toEqual({ site: "*", message: expect.stringContaining("https://") });
    expect(embedSitesProblem([])).toBeNull();
  });

  it("reads the field as the node wants it: one per line, trimmed, lower case, no trailing /", () => {
    expect(normalizeSite("  https://Shop.Example.com/ ")).toBe("https://shop.example.com");
    expect(sitesOf("https://a.example.com\n\n  https://*.B.example.com/\n")).toEqual(["https://a.example.com", "https://*.b.example.com"]);
  });
});

describe("which website the frame answers", () => {
  const sites = ["https://shop.example.com", "https://*.acme.example"];

  it("a listed origin, or a subdomain of a wildcard's", () => {
    expect(siteListed(sites, "https://shop.example.com")).toBe(true);
    expect(siteListed(sites, "https://eu.acme.example")).toBe(true);
    expect(siteListed(sites, "https://a.b.acme.example")).toBe(true);
  });

  it.each([
    ["https://evil.example.com"],
    ["http://shop.example.com"],
    ["https://shop.example.com:444"],
    ["https://acme.example"],
    ["https://evilacme.example"],
    ["https://eu.acme.example:8443"],
    ["http://eu.acme.example"],
    ["null"],
  ])("never %s", (origin) => {
    expect(siteListed(sites, origin)).toBe(false);
  });

  it("knows the package's route from anywhere else", () => {
    expect(packageFrameDesk("/app/desk-1/widget/frame.html")).toBe("desk-1");
    expect(packageFrameDesk("/widget/frame.html")).toBeNull();
    expect(packageFrameDesk("/0.4.0/widget/frame.html")).toBeNull();
    expect(packageFrameDesk("/app/desk-1/frame.html")).toBeNull();
  });

  it("reads the list from the node's well-known file for the desk, same origin", async () => {
    const asked: string[] = [];
    const fake = (body: unknown, ok = true) =>
      (async (url: string) => {
        asked.push(url);
        return { ok, json: async () => body } as Response;
      }) as unknown as typeof fetch;
    expect(await listedSites("desk 1", fake({ app: "desk 1", embedSites: ["https://shop.example.com", 7] }))).toEqual(["https://shop.example.com"]);
    expect(asked[0]).toBe("/app/desk%201/.well-known/calimero.json");
    expect(await listedSites("d", fake({ app: "d" }))).toEqual([]); // left out while none may frame it
    expect(await listedSites("d", fake(null, false))).toEqual([]);
  });
});

describe("the frame's parent, pinned to the node's list", () => {
  const parent = { name: "the frame's parent" };
  const other = { name: "another window" };
  const sites = Promise.resolve(["https://shop.example.com", "https://*.acme.example"]);

  it("takes its own parent on a listed website, then that origin alone", async () => {
    const pin = parentPin(sites, parent);
    expect(pin.target()).toBeNull();
    expect(await pin.accept({ source: parent, origin: "https://shop.example.com" } as MessageEvent)).toBe(true);
    expect(pin.target()).toBe("https://shop.example.com");
    // Another listed website, later, is not the parent this frame answers.
    expect(await pin.accept({ source: parent, origin: "https://eu.acme.example" } as MessageEvent)).toBe(false);
    expect(pin.target()).toBe("https://shop.example.com");
  });

  it("refuses an unlisted website, and any window but its parent", async () => {
    const pin = parentPin(sites, parent);
    expect(await pin.accept({ source: parent, origin: "https://evil.example.com" } as MessageEvent)).toBe(false);
    expect(await pin.accept({ source: other, origin: "https://shop.example.com" } as MessageEvent)).toBe(false);
    expect(pin.target()).toBeNull();
  });

  it("answers nobody while the node lists none, or cannot be read", async () => {
    expect(await parentPin(Promise.resolve([]), parent).accept({ source: parent, origin: "https://shop.example.com" } as MessageEvent)).toBe(false);
    const broken = parentPin(Promise.reject(new Error("offline")), parent);
    expect(await broken.accept({ source: parent, origin: "https://shop.example.com" } as MessageEvent)).toBe(false);
    expect(broken.target()).toBeNull();
  });

  it("the fallback frame keeps trusting the loader's host, as before", async () => {
    const pin = hostPin("https://shop.example.com", parent);
    expect(pin.target()).toBe("https://shop.example.com");
    expect(await pin.accept({ source: parent, origin: "https://shop.example.com" } as MessageEvent)).toBe(true);
    expect(await pin.accept({ source: parent, origin: "https://evil.example.com" } as MessageEvent)).toBe(false);
    expect(await pin.accept({ source: other, origin: "https://shop.example.com" } as MessageEvent)).toBe(false);
  });
});

describe("which embed code the console makes", () => {
  it("the package's only on its host, with websites listed and embedding allowed", () => {
    const listed = { sites: ["https://shop.example.com"], allowEmbedding: true };
    expect(framesFromPackage(true, listed)).toBe(true);
    expect(framesFromPackage(false, listed)).toBe(false);
    expect(framesFromPackage(true, { ...listed, allowEmbedding: false })).toBe(false);
    expect(framesFromPackage(true, { sites: [], allowEmbedding: true })).toBe(false);
    expect(framesFromPackage(true, null)).toBe(false);
  });

  it("a cluster without the list: 409 FEATURE_NOT_ACTIVE, or no such route", () => {
    expect(embedSitesUnsupported({ status: 409, code: "FEATURE_NOT_ACTIVE" })).toBe(true);
    expect(embedSitesUnsupported({ status: 405 })).toBe(true);
    expect(embedSitesUnsupported({ status: 404 })).toBe(true);
    expect(embedSitesUnsupported({ status: 400, code: "BAD_EMBED_SITE" })).toBe(false);
    expect(embedSitesUnsupported({ status: 403, code: "FORBIDDEN" })).toBe(false);
  });
});
