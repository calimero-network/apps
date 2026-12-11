import { BILLING_ENABLED } from "./lib/billing";
import { describe, expect, it } from "vitest";
import { linkedWorkspace, parseRoute, routeHash } from "./route";

describe("routes", () => {
  it("reads the page's own links", () => {
    expect(parseRoute("#/m/ab12")).toEqual({ page: "meeting", id: "ab12" });
    expect(parseRoute("#/actions")).toEqual({ page: "actions" });
    expect(parseRoute("")).toEqual({ page: "meetings" });
    expect(routeHash({ page: "meeting", id: "ab12" })).toBe("#/m/ab12");
  });

  it("reads a shared excerpt's address, and keeps a damaged one on the excerpt page", () => {
    const token = "pl_" + "A".repeat(43);
    const id = "0123456789abcdef0123456789abcdef";
    const target = { app: "KTjVV79cWHJgWutwUiJLMA", token, shareId: id };
    expect(parseRoute(`#/s/KTjVV79cWHJgWutwUiJLMA/${token}/${id}`)).toEqual({ page: "shared", target });
    expect(routeHash({ page: "shared", target })).toBe(`#/s/KTjVV79cWHJgWutwUiJLMA/${token}/${id}`);
    expect(parseRoute(`#/s/KTjVV79cWHJgWutwUiJLMA/${token}`)).toEqual({ page: "shared", target: null });
    expect(parseRoute("#/s/")).toEqual({ page: "shared", target: null });
    expect(routeHash({ page: "shared", target: null })).toBe("#/s");
  });

  it("reads the extension's links, which name the workspace", () => {
    expect(linkedWorkspace("#/w/KTjVV79cWHJgWutwUiJLMA/m/ab12")).toBe("KTjVV79cWHJgWutwUiJLMA");
    expect(parseRoute("#/w/KTjVV79cWHJgWutwUiJLMA/m/ab12")).toEqual({ page: "meeting", id: "ab12" });
    expect(linkedWorkspace("#/w/KTjVV79cWHJgWutwUiJLMA")).toBe("KTjVV79cWHJgWutwUiJLMA");
    expect(parseRoute("#/w/KTjVV79cWHJgWutwUiJLMA")).toEqual({ page: "meetings" });
  });

  it("names no workspace for other links or bad ids", () => {
    expect(linkedWorkspace("#/m/ab12")).toBeNull();
    expect(linkedWorkspace("#/w/<script>")).toBeNull();
  });

  it("reads and writes a link to one line of a meeting", () => {
    expect(parseRoute("#/m/ab12/7")).toEqual({ page: "meeting", id: "ab12", seq: 7 });
    expect(parseRoute("#/w/app1/m/ab12/0")).toEqual({ page: "meeting", id: "ab12", seq: 0 });
    expect(parseRoute("#/m/ab12/x")).toEqual({ page: "meeting", id: "ab12" });
    expect(routeHash({ page: "meeting", id: "ab12", seq: 7 })).toBe("#/m/ab12/7");
    expect(routeHash({ page: "meeting", id: "ab12" })).toBe("#/m/ab12");
  });

  it("has an install page", () => {
    expect(parseRoute("#/install")).toEqual({ page: "install" });
    expect(routeHash({ page: "install" })).toBe("#/install");
  });

  it("opens a workspace's delete dialog from the extension's link", () => {
    expect(parseRoute("#/w/KTjVV79cWHJgWutwUiJLMA/delete")).toEqual({ page: "delete", appId: "KTjVV79cWHJgWutwUiJLMA" });
    expect(routeHash({ page: "delete", appId: "app1" })).toBe("#/w/app1/delete");
    expect(linkedWorkspace("#/w/app1/delete")).toBe("app1");
    // Only the whole link: anything else is not a delete, and names no page.
    expect(parseRoute("#/delete")).toEqual({ page: "notfound" });
    expect(parseRoute("#/w/app1/delete/x")).toEqual({ page: "notfound" });
    expect(parseRoute("#/w/<b>/delete")).toEqual({ page: "notfound" });
  });

  it("reads and writes the collections and a collection on one of its tabs", () => {
    expect(parseRoute("#/collections")).toEqual({ page: "folders" });
    expect(routeHash({ page: "folders" })).toBe("#/collections");
    expect(parseRoute("#/w/app1/collections")).toEqual({ page: "folders" });
    expect(parseRoute("#/f/ab12")).toEqual({ page: "folder", id: "ab12" });
    expect(parseRoute("#/f/ab12/brief")).toEqual({ page: "folder", id: "ab12", tab: "brief" });
    expect(parseRoute("#/f/ab12/results")).toEqual({ page: "folder", id: "ab12", tab: "results" });
    // An unknown tab is the calls; a bad id is no collection.
    expect(parseRoute("#/f/ab12/secret")).toEqual({ page: "folder", id: "ab12" });
    expect(parseRoute("#/f/<b>")).toEqual({ page: "notfound" });
    expect(routeHash({ page: "folder", id: "ab12" })).toBe("#/f/ab12");
    expect(routeHash({ page: "folder", id: "ab12", tab: "calls" })).toBe("#/f/ab12");
    expect(routeHash({ page: "folder", id: "ab12", tab: "results" })).toBe("#/f/ab12/results");
    for (const r of [{ page: "folders" }, { page: "folder", id: "ab12", tab: "brief" }] as const) expect(parseRoute(routeHash(r))).toEqual(r);
  });

  it("reads pricing, the legal pages, the plan and the 404", () => {
    for (const doc of ["faq", "pricing", "terms", "privacy", "refunds"] as const) {
      expect(parseRoute(`#/${doc}`)).toEqual({ page: "doc", doc });
      expect(routeHash({ page: "doc", doc })).toBe(`#/${doc}`);
    }
    expect(parseRoute("#/cloud-ai")).toEqual({ page: "doc", doc: "pricing" });
    // The Billing page with billing on; Profile, as before, with it off.
    const plan = { page: BILLING_ENABLED ? "billing" : "profile" };
    expect(parseRoute("#/plan")).toEqual(plan);
    expect(parseRoute("#/credits")).toEqual(plan);
    expect(parseRoute("#/nope")).toEqual({ page: "notfound" });
    expect(parseRoute("#/w/app1/nope")).toEqual({ page: "notfound" });
    expect(routeHash({ page: "notfound" })).toBe("#/not-found");
    expect(parseRoute(routeHash({ page: "notfound" }))).toEqual({ page: "notfound" });
    // The bare page and the landing's in-page anchors are not a 404.
    expect(parseRoute("#/")).toEqual({ page: "meetings" });
    expect(parseRoute("#pricing")).toEqual({ page: "meetings" });
    expect(parseRoute("#/w/app1")).toEqual({ page: "meetings" });
  });
});
