import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  uploadBlob: vi.fn(),
  shareSnapshot: vi.fn(),
  revokeShares: vi.fn(),
  png: new ArrayBuffer(3),
}));
vi.mock("../api/useApi", () => ({
  useApi: () => ({
    client: { nodeUrl: "https://node.example/" },
    uploadBlob: h.uploadBlob,
    app: () => ({ shareSnapshot: h.shareSnapshot, revokeShares: h.revokeShares }),
  }),
}));
vi.mock("../utils/raster", () => ({ canvasToPngBytes: async () => h.png }));

import SnapshotShareDialog from "./SnapshotShareDialog";

const writeText = vi.fn();
const FILE = "ab".repeat(32);
const open = (onClose = () => {}) =>
  render(<SnapshotShareDialog ctxId="doc-1" render={() => document.createElement("canvas")} onClose={onClose} />);

beforeEach(() => {
  for (const fn of [h.uploadBlob, h.shareSnapshot, h.revokeShares]) fn.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(cleanup);

describe("SnapshotShareDialog", () => {
  it("uploads the render, mints the link and copies it", async () => {
    h.uploadBlob.mockResolvedValue({ blobId: FILE });
    h.shareSnapshot.mockResolvedValue({ token: "tok", shareId: "s1", expiresAt: "1" });
    open();
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Snapshot link copied/);
    expect(h.uploadBlob).toHaveBeenCalledWith(h.png, "doc-1");
    expect(h.shareSnapshot).toHaveBeenCalledWith({ file: FILE });
    const url = writeText.mock.calls[0][0] as string;
    expect(url.startsWith("https://node.example/apps/doc-1/public/getShared?args=")).toBe(true);
    expect(decodeURIComponent(url.split("args=")[1])).toBe(JSON.stringify({ token: "tok" }));
  });

  it("revokes the caller's links", async () => {
    h.revokeShares.mockResolvedValue(null);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Revoke my links" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Your snapshot links are revoked");
    expect(h.revokeShares).toHaveBeenCalledWith({ shareId: null });
  });

  it("shows why the document refused", async () => {
    h.uploadBlob.mockResolvedValue({ blobId: FILE });
    h.shareSnapshot.mockRejectedValue(new Error("view only"));
    open();
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/view only/);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("closes from the close button", () => {
    const onClose = vi.fn();
    open(onClose);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });
});
