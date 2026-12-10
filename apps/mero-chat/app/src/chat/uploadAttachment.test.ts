import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  shrinkImage: vi.fn(),
  uploadBlobDirect: vi.fn(),
  getContextId: vi.fn(),
}));
vi.mock("@calimero-apps/image-shrink", () => ({ shrinkImage: h.shrinkImage }));
vi.mock("../api/calimero", () => ({ getContextId: h.getContextId }));
vi.mock("../api/dataSource/groupApiDataSource", () => ({ uploadBlobDirect: h.uploadBlobDirect }));

import { uploadChatAttachment } from "./uploadAttachment";

const original = new File([new Uint8Array(1000)], "photo.png", { type: "image/png" });
const shrunk = new Blob([new Uint8Array(100)], { type: "image/jpeg" });

beforeEach(() => {
  vi.resetAllMocks();
  h.getContextId.mockReturnValue("ctx");
  h.uploadBlobDirect.mockResolvedValue({ data: { blobId: "b1" } });
  URL.createObjectURL = vi.fn(() => "blob:preview");
});

describe("uploadChatAttachment", () => {
  it("uploads and describes the shrunk bytes", async () => {
    h.shrinkImage.mockResolvedValue(shrunk);
    const res = await uploadChatAttachment(original);
    expect(h.uploadBlobDirect).toHaveBeenCalledWith(shrunk, "ctx");
    expect(res.file).toMatchObject({ blobId: "b1", name: "photo.jpg", size: 100, type: "image/jpeg" });
    expect(URL.createObjectURL).toHaveBeenCalledWith(shrunk);
  });

  it("keeps the name when the bytes kept their type", async () => {
    h.shrinkImage.mockResolvedValue(original);
    const res = await uploadChatAttachment(original);
    expect(res.file.name).toBe("photo.png");
  });

  it("gives a re-encoded file a name with no extension one", async () => {
    h.shrinkImage.mockResolvedValue(shrunk);
    const res = await uploadChatAttachment(new File([new Uint8Array(1000)], "scan", { type: "image/png" }));
    expect(res.file.name).toBe("scan.jpg");
  });

  it("does not shrink when there is no conversation", async () => {
    h.getContextId.mockReturnValue(null);
    await expect(uploadChatAttachment(original)).rejects.toThrow(/Open a channel/);
    expect(h.shrinkImage).not.toHaveBeenCalled();
  });
});
