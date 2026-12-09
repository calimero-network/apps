import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  callWithBody: vi.fn(),
  viewStream: vi.fn(),
  apps: { call: vi.fn(), view: vi.fn(), publicViewRead: vi.fn() },
  nodeUrl: "https://node.example/",
}));

vi.mock("./calimero", () => ({
  after: () => {},
  getContextId: () => "app-open",
  getClient: () => h,
}));

import {
  deleteBlob,
  downloadBlob,
  isUsableBlobId,
  revokeAllShares,
  revokeFileShares,
  shareFile,
  shareUrl,
  toBlobIdHex,
  uploadBlob,
} from "./blobs";

const ID = "ab".repeat(32);

beforeEach(() => {
  h.callWithBody.mockReset();
  h.viewStream.mockReset();
  for (const fn of Object.values(h.apps)) fn.mockReset();
});

describe("blob ids", () => {
  it("are 64 lowercase hex characters", () => {
    expect(toBlobIdHex(ID.toUpperCase())).toBe(ID);
    expect(toBlobIdHex(`0x${ID}`)).toBe(ID);
    expect(toBlobIdHex(new Uint8Array(32).fill(0xab))).toBe(ID);
    expect(toBlobIdHex("not-a-blob")).toBe("");
    expect(isUsableBlobId(ID)).toBe(true);
    expect(isUsableBlobId("abc")).toBe(false);
  });
});

describe("uploadBlob", () => {
  it("sends the bytes as the body of uploadFile and answers the hex id", async () => {
    h.callWithBody.mockResolvedValue({ result: { blobId: ID.toUpperCase(), size: "3" }, index: 1, events: [] });
    await expect(uploadBlob(new Uint8Array([1, 2, 3]), "app-1")).resolves.toEqual({ blobId: ID, size: 3 });
    expect(h.callWithBody).toHaveBeenCalledWith("app-1", "uploadFile", {}, new Uint8Array([1, 2, 3]), {});
  });

  it("needs the conversation", async () => {
    await expect(uploadBlob(new Uint8Array([1]), "")).rejects.toThrow(/app id/);
  });
});

describe("downloadBlob / deleteBlob", () => {
  it("reads the downloadFile stream as a Blob", async () => {
    h.viewStream.mockImplementation(async function* () {
      yield new Uint8Array([7]);
      yield new Uint8Array([8]);
      return { size: 2, sha256: "" };
    });
    const blob = await downloadBlob(ID, "app-1");
    expect(h.viewStream).toHaveBeenCalledWith("app-1", "downloadFile", { blobId: ID }, {});
    expect(blob.size).toBe(2);
  });

  it("refuses an id that is not one", async () => {
    await expect(downloadBlob("nope", "app-1")).rejects.toThrow(/usable blob id/);
  });

  it("discards an unsent upload of the open conversation when none is named", async () => {
    h.apps.call.mockResolvedValue({ result: true, index: 1, events: [] });
    await deleteBlob(ID);
    expect(h.apps.call).toHaveBeenCalledWith(
      expect.objectContaining({ app: "app-open", method: "discardUpload" }),
      expect.anything(),
    );
  });
});

describe("share links", () => {
  it("name the public route of the app with the token as its argument", () => {
    const url = shareUrl("https://node.example/", "app-1", "t.k");
    expect(url).toBe(`https://node.example/apps/app-1/public/getShared?args=${encodeURIComponent('{"token":"t.k"}')}`);
  });

  it("are minted by shareLink for the file", async () => {
    h.apps.call.mockResolvedValue({ result: { token: "t.k", expiresAt: "1700086400" }, index: 1, events: [] });
    const link = await shareFile(ID, "app-1");
    expect(link.expiresAt).toBe(1700086400);
    expect(link.url).toContain("/apps/app-1/public/getShared?args=");
    expect(h.apps.call).toHaveBeenCalledWith(
      expect.objectContaining({ app: "app-1", method: "shareLink", args: { blobId: ID } }),
      expect.anything(),
    );
  });

  it("are withdrawn by revokeShares for the file", async () => {
    h.apps.call.mockResolvedValue({ result: null, index: 1, events: [] });
    await revokeFileShares(ID, "app-1");
    expect(h.apps.call).toHaveBeenCalledWith(
      expect.objectContaining({ app: "app-1", method: "revokeShares", args: { blobId: ID } }),
      expect.anything(),
    );
  });

  it("are all withdrawn by revokeShares with no file", async () => {
    h.apps.call.mockResolvedValue({ result: null, index: 1, events: [] });
    await revokeAllShares("app-1");
    expect(h.apps.call).toHaveBeenCalledWith(
      expect.objectContaining({ app: "app-1", method: "revokeShares", args: { blobId: null } }),
      expect.anything(),
    );
  });

  it("refuse an id that is not one", async () => {
    await expect(shareFile("nope", "app-1")).rejects.toThrow(/usable blob id/);
    await expect(revokeFileShares("nope", "app-1")).rejects.toThrow(/usable blob id/);
  });
});
