import { describe, expect, it, vi } from "vitest";

import { MeroModelsClient } from "./generated/client";
import { u64 } from "./meroModels";
import { clientTransport, tooLarge } from "./editor/blobs";
import { MAX_BLOB_BYTES, MAX_PART_BYTES, makeObject } from "./editor/model";
import { withRoutes } from "@calimero-apps/connect/testing";

describe("the generated MeroModelsClient", () => {
  it("routes calls through the log and views to a node, `now` as a decimal string", async () => {
    const call = vi.fn().mockResolvedValue({ index: 3, result: ["a"], events: [] });
    const view = vi.fn().mockResolvedValue({ index: 3, result: [] });
    const after = vi.fn();
    const c = new MeroModelsClient(withRoutes({ call, view }), "app-1", { after });
    const cube = { ...makeObject("cube", []), id: "a" };

    expect(await c.putObjects({ objects: [cube], now: u64(1727000000000.7) })).toEqual(["a"]);
    expect(call).toHaveBeenCalledWith("app-1", "putObjects", { objects: [cube], now: "1727000000000" });
    await c.listHistory({ assetId: "m" });
    expect(view).toHaveBeenCalledWith("app-1", "listHistory", { assetId: "m" });
    expect(after).toHaveBeenCalledTimes(2);
  });

  it("runs `after` when a request fails too", async () => {
    const after = vi.fn();
    const c = new MeroModelsClient(
      withRoutes({ call: vi.fn().mockRejectedValue(new Error("422 Forbidden")), view: vi.fn() }),
      "app-1",
      { after },
    );
    await expect(c.clearScene()).rejects.toThrow("Forbidden");
    expect(after).toHaveBeenCalledOnce();
  });
});

describe("blobs", () => {
  const files = () => ({
    putPart: vi.fn(async (data: Uint8Array) => (data[0] === 2 ? "CD" : "AB").repeat(32)),
    readBlob: vi.fn(async function* () {
      yield new Uint8Array([1, 2]);
      yield new Uint8Array([3]);
    }),
  });

  it("sends a file as one part and names it by its lowercase hex id, and reads it back whole", async () => {
    const f = files();
    const t = clientTransport(f);
    expect(await t.upload(new Uint8Array(3), "app-1")).toEqual({ blobId: "ab".repeat(32), size: 3 });
    expect(f.putPart).toHaveBeenCalledOnce();
    expect(new Uint8Array(await t.download("ab".repeat(32), "app-1"))).toEqual(new Uint8Array([1, 2, 3]));
    expect(f.readBlob).toHaveBeenCalledWith({ blobId: "ab".repeat(32) });
  });

  it("sends a file over 16 MiB in parts, in order, named by their ids joined by +", async () => {
    const f = files();
    const data = new Uint8Array(MAX_PART_BYTES + 5);
    data[MAX_PART_BYTES] = 2;
    const res = await clientTransport(f).upload(data, "app-1");
    expect(res).toEqual({ blobId: `${"ab".repeat(32)}+${"cd".repeat(32)}`, size: MAX_PART_BYTES + 5 });
    expect(f.putPart.mock.calls.map(([d]) => d.byteLength)).toEqual([MAX_PART_BYTES, 5]);
  });

  it("refuses a file larger than a mesh or texture may be, before uploading", async () => {
    expect(MAX_BLOB_BYTES).toBe(49_545_216);
    expect(tooLarge(MAX_BLOB_BYTES)).toBeNull();
    expect(tooLarge(MAX_BLOB_BYTES + 1)).toContain("at most 47.25 MiB");
    const f = files();
    const t = clientTransport(f);
    await expect(t.upload(new Uint8Array(MAX_BLOB_BYTES + 1), "app-1")).rejects.toThrow("47.25 MiB");
    expect(f.putPart).not.toHaveBeenCalled();
  });
});
