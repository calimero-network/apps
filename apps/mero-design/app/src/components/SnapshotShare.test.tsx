import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ shareSnapshot: vi.fn(), revokeSnapshotShares: vi.fn() }));
vi.mock("../api/rpc", () => h);

import SnapshotShare from "./SnapshotShare";

const writeText = vi.fn();
const bytes = new Uint8Array([1, 2, 3]);

beforeEach(() => {
  h.shareSnapshot.mockReset();
  h.revokeSnapshotShares.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(cleanup);

describe("SnapshotShare", () => {
  it("renders the canvas, mints the link and copies it", async () => {
    h.shareSnapshot.mockResolvedValue("https://node.example/apps/b/public/getShared?args=x");
    const renderPng = vi.fn(() => bytes);
    render(<SnapshotShare contextId="board-1" renderPng={renderPng} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/view-only/);
    expect(writeText).not.toHaveBeenCalled();
  });
});
