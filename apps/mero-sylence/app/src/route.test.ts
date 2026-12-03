import { describe, expect, it } from "vitest";
import { linkedWorkspace, parseRoute, routeHash } from "./route";

describe("routes", () => {
  it("reads the page's own links", () => {
    expect(parseRoute("#/m/ab12")).toEqual({ page: "meeting", id: "ab12" });
    expect(parseRoute("#/actions")).toEqual({ page: "actions" });
    expect(parseRoute("")).toEqual({ page: "meetings" });
    expect(routeHash({ page: "meeting", id: "ab12" })).toBe("#/m/ab12");
  });

  it("reads a shared excerpt's link, payload and all", () => {
    expect(parseRoute("#/s/zAbC-_9")).toEqual({ page: "shared", payload: "zAbC-_9" });
    expect(parseRoute("#/s/")).toEqual({ page: "shared", payload: "" });
    expect(routeHash({ page: "shared", payload: "zAbC" })).toBe("#/s/zAbC");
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
    // Only the whole link: anything else is not a delete.
    expect(parseRoute("#/delete")).toEqual({ page: "meetings" });
    expect(parseRoute("#/w/app1/delete/x")).toEqual({ page: "meetings" });
    expect(parseRoute("#/w/<b>/delete")).toEqual({ page: "meetings" });
  });
});
