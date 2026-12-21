import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  uploadBlob: vi.fn(),
  shareSnapshot: vi.fn(),
  revokeShares: vi.fn(),
  readPublicLinks: vi.fn(),
  setPublicLinks: vi.fn(),
  png: new ArrayBuffer(3),
}));
vi.mock("../api/useApi", () => ({
  useApi: () => ({
    client: { nodeUrl: "https://node.example/" },
    uploadBlob: h.uploadBlob,
    app: () => ({ shareSnapshot: h.shareSnapshot, revokeShares: h.revokeShares }),
  }),
}));
vi.mock("../api/sessionContext", () => ({ useSignedIn: () => ({ client: {}, passkey: () => ({}) }) }));
vi.mock("../api/publicLinks", () => ({ readPublicLinks: h.readPublicLinks, setPublicLinks: h.setPublicLinks }));
vi.mock("../contexts/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../utils/raster", () => ({ canvasToPngBytes: async () => h.png }));

import SnapshotShareDialog from "./SnapshotShareDialog";

const writeText = vi.fn();
const FILE = "ab".repeat(32);
const open = (onClose = () => {}) =>
  render(<SnapshotShareDialog ctxId="doc-1" render={() => document.createElement("canvas")} onClose={onClose} />);

beforeEach(() => {
  for (const fn of [h.uploadBlob, h.shareSnapshot, h.revokeShares, h.setPublicLinks]) fn.mockReset();
  h.readPublicLinks.mockReset().mockResolvedValue({ on: true, canChange: false });
  h.setPublicLinks.mockResolvedValue(undefined);
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(cleanup);

const copyButton = () =>
  waitFor(() => {
    const b = screen.getByRole("button", { name: "Copy share link" });
    expect((b as HTMLButtonElement).disabled).toBe(false);
    return b;
  });

describe("SnapshotShareDialog", () => {
  it("uploads the render, mints the link and copies it", async () => {
    h.uploadBlob.mockResolvedValue({ blobId: FILE });
    h.shareSnapshot.mockResolvedValue({ token: "tok", shareId: "s1", expiresAt: "1" });
    open();
    fireEvent.click(await copyButton());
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
    fireEvent.click(await copyButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(/view only/);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("closes from the close button", () => {
    const onClose = vi.fn();
    open(onClose);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("does not mint while public links are off, and turns them on for an owner", async () => {
    h.readPublicLinks.mockResolvedValue({ on: false, canChange: true });
    open();
    expect(await screen.findByText("Public links are off for this workspace.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy share link" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(h.setPublicLinks).toHaveBeenCalledWith(expect.anything(), "doc-1", true, expect.anything());
    expect(h.uploadBlob).not.toHaveBeenCalled();
  });

  it("asks a member to get the owner or an admin to turn them on", async () => {
    h.readPublicLinks.mockResolvedValue({ on: false, canChange: false });
    open();
    expect(await screen.findByText(/Ask the owner or an admin to turn them on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });
});
