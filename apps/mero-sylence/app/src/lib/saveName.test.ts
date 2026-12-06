import { afterEach, describe, expect, it, vi } from "vitest";
import { lastUsedName } from "@calimero-apps/names";
import { saveNameToWorkspaces } from "./orgs";

function fakeClient(apps: Array<{ appId: string; name: string; org: string | null }>, refuse: string[] = []) {
  const memberMetadata = vi.fn(async ({ org }: { org: string }) => {
    if (refuse.includes(org)) throw new Error("refused");
  });
  return {
    memberMetadata,
    client: {
      apps: { list: vi.fn(async () => ({ apps: apps.map((a) => ({ ...a, owner: "acc-1" })) })) },
      orgs: { memberMetadata, get: vi.fn(async () => ({ memberMetadata: { "acc-1": { avatar: "a" } } })) },
    },
  };
}

afterEach(() => localStorage.clear());

describe("saveNameToWorkspaces", () => {
  it("names you once in each org holding one of your workspaces, keeping your other details", async () => {
    const { client, memberMetadata } = fakeClient([
      { appId: "w1", name: "Design team", org: "o1" },
      { appId: "w2", name: "Roadmap", org: "o1" },
      { appId: "w3", name: "Sales", org: "o2" },
    ]);
    const r = await saveNameToWorkspaces(client as never, "bundle", "acc-1", " John ", { org: "o1", name: "Design team" });
    expect(memberMetadata).toHaveBeenCalledTimes(2);
    expect(memberMetadata).toHaveBeenCalledWith({ org: "o2", account: "acc-1", metadata: { avatar: "a", name: "John" } });
    expect(r).toEqual({ saved: ["Design team", "Roadmap", "Sales"], failed: [] });
    expect(lastUsedName()).toBe("John");
  });

  it("reports the workspaces whose org refused", async () => {
    const { client } = fakeClient(
      [
        { appId: "w1", name: "Design team", org: "o1" },
        { appId: "w3", name: "Sales", org: "o2" },
      ],
      ["o2"],
    );
    const r = await saveNameToWorkspaces(client as never, "bundle", "acc-1", "Eve", { org: "o1", name: "Design team" });
    expect(r).toEqual({ saved: ["Design team"], failed: ["Sales"] });
  });

  it("still saves to the open workspace when the list can't be read", async () => {
    const { client, memberMetadata } = fakeClient([]);
    client.apps.list.mockRejectedValueOnce(new Error("offline"));
    const r = await saveNameToWorkspaces(client as never, "bundle", "acc-1", "Sam", { org: "o1", name: "Design team" });
    expect(memberMetadata).toHaveBeenCalledOnce();
    expect(r).toEqual({ saved: ["Design team"], failed: [] });
  });

  it("only remembers the name when you have no workspace", async () => {
    const { client, memberMetadata } = fakeClient([]);
    const r = await saveNameToWorkspaces(client as never, "bundle", "acc-1", "Alex", { org: null, name: null });
    expect(memberMetadata).not.toHaveBeenCalled();
    expect(r).toEqual({ saved: [], failed: [] });
    expect(lastUsedName()).toBe("Alex");
  });
});
