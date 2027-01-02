import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  shareSnapshot: vi.fn(),
  revokeSnapshotShares: vi.fn(),
  readPublicLinks: vi.fn(),
  setPublicLinks: vi.fn(),
}));
vi.mock("../api/rpc", () => ({ shareSnapshot: h.shareSnapshot, revokeSnapshotShares: h.revokeSnapshotShares }));
vi.mock("../api/publicLinks", () => ({ readPublicLinks: h.readPublicLinks, setPublicLinks: h.setPublicLinks }));
vi.mock("../contexts/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));

import SnapshotShare from "./SnapshotShare";

const writeText = vi.fn();
const bytes = new Uint8Array([1, 2, 3]);

beforeEach(() => {
  h.shareSnapshot.mockReset();
  h.revokeSnapshotShares.mockReset();
  h.readPublicLinks.mockReset().mockResolvedValue({ on: true, canChange: false });
  h.setPublicLinks.mockReset().mockResolvedValue(undefined);
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(cleanup);

const copyButton = () => waitFor(() => {
  const b = screen.getByRole("button", { name: "Copy share link" });
  expect((b as HTMLButtonElement).disabled).toBe(false);
  return b;
});

describe("SnapshotShare", () => {
  it("renders the canvas, mints the link and copies it", async () => {
    h.shareSnapshot.mockResolvedValue("https://node.example/apps/b/public/getShared?args=x");
    const renderPng = vi.fn(() => bytes);
    render(<SnapshotShare contextId="board-1" renderPng={renderPng} />);
    fireEvent.click(await copyButton());
    expect(await screen.findByRole("status")).toHaveTextContent(/Snapshot link copied/);
    expect(h.shareSnapshot).toHaveBeenCalledWith(bytes, "board-1");
    expect(writeText).toHaveBeenCalledWith("https://node.example/apps/b/public/getShared?args=x");
  });

  it("revokes the caller's links", async () => {
    h.revokeSnapshotShares.mockResolvedValue(undefined);
    render(<SnapshotShare contextId="board-1" renderPng={() => bytes} />);
    fireEvent.click(screen.getByRole("button", { name: "Revoke my links" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Your snapshot links are revoked");
    expect(h.revokeSnapshotShares).toHaveBeenCalledWith("board-1");
  });

  it("shows why the board refused", async () => {
    h.shareSnapshot.mockRejectedValue(new Error("view-only: editor or admin access is required"));
    render(<SnapshotShare contextId="board-1" renderPng={() => bytes} />);
    fireEvent.click(await copyButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(/view-only/);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("does not mint while public links are off, and turns them on for an owner", async () => {
    h.readPublicLinks.mockResolvedValue({ on: false, canChange: true });
    render(<SnapshotShare contextId="board-1" renderPng={() => bytes} />);
    expect(await screen.findByText("Public links are off for this workspace.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy share link" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(h.setPublicLinks).toHaveBeenCalledWith("board-1", true);
    expect(h.shareSnapshot).not.toHaveBeenCalled();
  });

  it("asks a member to get the owner or an admin to turn them on", async () => {
    h.readPublicLinks.mockResolvedValue({ on: false, canChange: false });
    render(<SnapshotShare contextId="board-1" renderPng={() => bytes} />);
    expect(await screen.findByText(/Ask the owner or an admin to turn them on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });
});
