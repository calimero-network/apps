import { describe, expect, it, vi } from "vitest";
import { offerOf } from "./feedOffer";
import { HyperfeedClient } from "./generated/client";

describe("the feed an app Hyperfeed opens is told of", () => {
  it("is one only you read, never one others do", async () => {
    vi.spyOn(HyperfeedClient.prototype, "autoConnectCode").mockResolvedValue("code");
    const offer = (grants: object[]) => offerOf({ session: { accountId: "me" }, apps: { get: async () => ({ org: "o", grants }) } } as never, "f", "chat");
    const mine = { feed: "f", code: "code", org: "o", account: "me" };
    expect(await offer([])).toEqual(mine);
    expect(await offer([{ kind: "team", team: "t" }])).toEqual(mine);
    for (const kind of ["org", "anyone", "link"]) expect(await offer([{ kind }])).toBeNull();
  });
});
