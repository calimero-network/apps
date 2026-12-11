import { afterEach, describe, expect, it } from "vitest";

import { getActive, setActive } from "./workspaceStore";

afterEach(() => localStorage.clear());

describe("the active workspace", () => {
  it("remembers its name, and reads one stored without a name", () => {
    setActive({ appId: "a1", org: "o1", name: "Standup" });
    expect(getActive()).toEqual({ appId: "a1", org: "o1", name: "Standup" });
    setActive({ appId: "a2", org: null });
    expect(getActive()).toEqual({ appId: "a2", org: null });
  });
});
