import { AppError } from "@calimero-network/mero-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bindApi } from "./client";
import {
  createBoard,
  getBlob,
  listBoards,
  listGroupMembers,
  listOtherTeams,
  listTeams,
  design,
  finishTeam,
  i64,
  optI64,
  readElements,
  uploadBlob,
} from "./rpc";
const setCachedBlob = vi.fn();
vi.mock("../utils/blobCache", () => ({
  getCachedBlob: async () => null,
  setCachedBlob: (...a: unknown[]) => setCachedBlob(...a),
}));
import { withRoutes } from "@calimero-apps/connect/testing";

// The fake holds wrapper-named mocks (`view`, `listApps`, ...); `withRoutes` routes the client's methods to them.
function bind(client: object) {
  const after = vi.fn();
  bindApi({
    client: withRoutes(client),
    accountId: "acct-me",
    source: "bundle-hash",
    passkey: () => ({ create: vi.fn(), get: vi.fn() }),
    after,
    scope: "local:acct-me",
  });
  return after;
}

afterEach(() => bindApi(null));

describe("the board's contract", () => {
  it("fails loudly before anyone is signed in", async () => {
    await expect(design("b").getBoard()).rejects.toThrow(/Not signed in/);
  });

  it("sends a call through the log and a view to a node, on the component's wire", async () => {
    const call = vi.fn().mockResolvedValue({ index: 2, result: "e1", events: [] });
    const view = vi.fn().mockResolvedValue({ index: 2, result: "admin" });
    const after = bind(withRoutes({ call, view }));
    await design("board-1").setLayerIndex({ id: "e1", index: 0, updatedAt: i64(9) });
    expect(call).toHaveBeenCalledWith("board-1", "setLayerIndex", { id: "e1", index: 0, updatedAt: "9" });
    expect(await design("board-1").myRole()).toBe("admin");
    expect(view).toHaveBeenCalledWith("board-1", "myRole", {});
    expect(after).toHaveBeenCalledTimes(2);
  });

  it("reads a board larger than a page whole, page by page", async () => {
    const el = (id: string) => ({ id, data: { kind: "rect" }, label: null });
    const view = vi
      .fn()
      .mockResolvedValueOnce({ index: 1, result: { items: [el("a"), el("b")], nextCursor: "c1" } })
      .mockResolvedValueOnce({ index: 1, result: { items: [el("c")], nextCursor: null } });
    bind({ view });
    const els = await readElements(design("board-1"));
    expect(els.map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(view).toHaveBeenNthCalledWith(1, "board-1", "getElementsPage", { cursor: null, limit: 1000 });
    expect(view).toHaveBeenNthCalledWith(2, "board-1", "getElementsPage", { cursor: "c1", limit: 1000 });
  });

  it("throws the contract's own message", async () => {
    const refusal = new AppError("app error", {
      code: "Forbidden",
      fields: { message: "view-only: editor or admin access is required to modify this board" },
    });
    bind(withRoutes({ call: vi.fn().mockRejectedValue(refusal) }));
    await expect(design("board-1").deleteElement({ id: "e" })).rejects.toThrow(/^view-only/);
  });

  it("sends 64-bit integers as decimal strings and refuses anything that is not one", () => {
    expect(i64(1727000010000)).toBe("1727000010000");
    expect(i64(-12.6)).toBe("-12");
    expect(i64(5n)).toBe("5");
    expect(i64("42")).toBe("42");
    expect(optI64(null)).toBeNull();
    expect(optI64(undefined)).toBeNull();
    expect(() => i64("soon")).toThrow(/must be an integer/);
    expect(() => i64(Number.NaN)).toThrow(/must be an integer/);
  });
});

describe("teams and boards", () => {
  it("lists the account's organizations holding boards as teams", async () => {
    bind(withRoutes({
      me: vi.fn().mockResolvedValue({ orgs: [{ orgId: "org-1", name: "Design", role: "member" }] }),
      listApps: vi.fn().mockResolvedValue([{ appId: "b1", name: "Board", owner: "x", org: "org-1", bundle: "bundle-hash" }]),
    }));
    expect(await listTeams()).toEqual([{ namespaceId: "org-1", name: "Design", role: "member" }]);
  });

  // The account of the bug: in `overworld`, which holds only a Hyperfeed Blocks world.
  it("leaves out an org made for another app, which only connecting offers", async () => {
    const blocks = { appId: "w1", name: "overworld", owner: "x", org: "ow", bundle: "blocks", package: "com.calimero.mero-blocks" };
    bind(withRoutes({
      me: vi.fn().mockResolvedValue({ orgs: [{ orgId: "ow", name: "overworld", role: "owner" }] }),
      listApps: vi.fn(async (f?: { bundle?: string }) => [blocks].filter((a) => !f?.bundle || a.bundle === f.bundle)),
      getOrg: vi.fn().mockResolvedValue({ members: { x: "owner" }, metadata: null }),
    }));
    expect(await listTeams()).toEqual([]);
    expect((await listOtherTeams()).map((o) => [o.orgId, o.label])).toEqual([["ow", "Hyperfeed Blocks: overworld"]]);
  });

  it("lists a team made here before it holds a board", async () => {
    bind(withRoutes({
      me: vi.fn().mockResolvedValue({ orgs: [{ orgId: "org-9", name: "New", role: "owner" }] }),
      listApps: vi.fn().mockResolvedValue([]),
      getOrg: vi.fn().mockResolvedValue({ members: {}, metadata: { createdFor: "bundle-hash" } }),
    }));
    expect(await listTeams()).toEqual([{ namespaceId: "org-9", name: "New", role: "owner" }]);
  });

  it("sets up a team whose members may create boards and invite", async () => {
    const setCapabilities = vi.fn().mockResolvedValue(undefined);
    bind(withRoutes({ setCapabilities }));
    expect(await finishTeam("org-9")).toEqual({ namespaceId: "org-9" });
    expect(setCapabilities).toHaveBeenCalledWith("org-9", expect.any(Number), expect.anything());
  });

  it("keeps the team when members could not be given the defaults, and says so", async () => {
    bind(withRoutes({ setCapabilities: vi.fn().mockRejectedValue(new Error("no")) }));
    const made = await finishTeam("org-9");
    expect(made.namespaceId).toBe("org-9");
    expect(made.warning).toMatch(/will not be able to create boards/);
  });

  it("lists a team's boards from this app's instances in its organization", async () => {
    const listApps = vi.fn().mockResolvedValue([
      { appId: "b2", name: "Zeta", owner: "o", org: "org-1" },
      { appId: "b1", name: "Alpha", owner: "o", org: "org-1" },
      { appId: "x", name: "Other", owner: "o", org: "org-2" },
    ]);
    bind({ listApps });
    expect((await listBoards("org-1")).map((b) => b.name)).toEqual(["Alpha", "Zeta"]);
    expect(listApps).toHaveBeenCalledWith({ bundle: "bundle-hash" });
  });

  it("creates a board in the team and names it on the contract", async () => {
    const createApp = vi.fn().mockResolvedValue("board-9");
    const call = vi.fn().mockResolvedValue({ index: 1, result: null, events: [] });
    bind(withRoutes({ createApp, call }));
    expect(await createBoard("org-1", "Landing")).toBe("board-9");
    expect(createApp).toHaveBeenCalledWith("Landing", "bundle-hash", { org: "org-1" });
    expect(call).toHaveBeenCalledWith("board-9", "updateBoard", { name: "Landing", description: "" });
  });

  it("reads the team's members with the two roles the screens show", async () => {
    bind(withRoutes({
      getOrg: vi.fn().mockResolvedValue({
        name: "Design",
        members: { a: "owner", b: "admin", c: "member", d: "guest" },
        memberMetadata: { c: { name: "Cy" } },
      }),
    }));
    expect((await listGroupMembers("org-1")).members).toEqual([
      { identity: "a", role: "Admin", owner: true },
      { identity: "b", role: "Admin" },
      { identity: "c", role: "Member", name: "Cy" },
      { identity: "d", role: "Member" },
    ]);
  });
});

describe("blobs", () => {
  it("sends the bytes as the body of the contract's uploadBlob and keeps the hex id", async () => {
    const callWithBody = vi.fn().mockResolvedValue({ index: 3, result: "ab".repeat(32), events: [] });
    bind({ callWithBody });
    expect(await uploadBlob(new Uint8Array([1, 2, 3]), "board-1")).toEqual({ blobId: "ab".repeat(32) });
    expect(callWithBody).toHaveBeenCalledWith("board-1", "uploadBlob", {}, new Uint8Array([1, 2, 3]));
    await expect(uploadBlob(new Uint8Array(), "")).rejects.toThrow(/board's id/);
  });

  it("keeps an uploaded file in the local blob cache so undo can put it again", async () => {
    const callWithBody = vi.fn().mockResolvedValue({ index: 3, result: "ab".repeat(32), events: [] });
    bind({ callWithBody });
    setCachedBlob.mockClear();
    await uploadBlob(new Uint8Array([0, 1, 2, 3]).subarray(1), "board-1");
    expect(setCachedBlob).toHaveBeenCalledTimes(1);
    const [id, buf] = setCachedBlob.mock.calls[0] as unknown as [string, ArrayBuffer];
    expect(id).toBe("ab".repeat(32));
    expect(new Uint8Array(buf)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("reads the file back whole through the contract's blob stream", async () => {
    const viewStream = vi.fn(async function* () {
      yield new Uint8Array([7, 8]);
      yield new Uint8Array([9]);
      return { size: 3, sha256: "" };
    });
    bind({ viewStream });
    const buf = await getBlob("cd".repeat(32), "board-1");
    expect(new Uint8Array(buf)).toEqual(new Uint8Array([7, 8, 9]));
    expect(viewStream).toHaveBeenCalledWith("board-1", "blob", { id: "cd".repeat(32) });
  });
});
