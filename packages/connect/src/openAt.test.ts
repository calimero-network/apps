// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { captureOpenAt, openAtPending, openQuery, takeOpenAt } from "./openAt";

beforeEach(() => sessionStorage.clear());

describe("a place another app's page opened", () => {
  it("comes off the address, keeps the rest of it, and is taken once", () => {
    const at = { app: "abc-123", item: "deal/1 & 2" };
    window.history.replaceState(null, "", `/crm${openQuery(at)}&invite=t#x`);
    captureOpenAt();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/crm?invite=t#x");
    expect(openAtPending()).toEqual(at);
    expect(takeOpenAt()).toEqual(at);
    expect(takeOpenAt()).toBeNull();
  });

  it("is nothing for an address that names no instance", () => {
    window.history.replaceState(null, "", "/?open=../../evil&item=x");
    captureOpenAt();
    expect(window.location.search).toBe("");
    expect(takeOpenAt()).toBeNull();
  });
});
