import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ shareFile: vi.fn(), revokeFileShares: vi.fn() }));
vi.mock("../api/blobs", () => h);

import ShareControls from "./ShareControls";

const ID = "ab".repeat(32);
const writeText = vi.fn();

beforeEach(() => {
  h.shareFile.mockReset();
  h.revokeFileShares.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});
afterEach(cleanup);

describe("ShareControls", () => {
  it("copies a fresh link and says when public links do not work", async () => {
    h.shareFile.mockResolvedValue({
      url: "https://node.example/apps/a/public/getShared?args=x",
      expiresAt: 1,
    });
    render(<ShareControls blobId={ID} contextId="app-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      /only while the deployer allows public file links/,
    );
    expect(h.shareFile).toHaveBeenCalledWith(ID, "app-1");
    expect(writeText).toHaveBeenCalledWith(
      "https://node.example/apps/a/public/getShared?args=x",
    );
  });

  it("revokes the file's links", async () => {
    h.revokeFileShares.mockResolvedValue(undefined);
    render(<ShareControls blobId={ID} contextId="app-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Revoke share links" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Share links revoked",
    );
    expect(h.revokeFileShares).toHaveBeenCalledWith(ID, "app-1");
  });

  it("shows why a request was refused", async () => {
    h.revokeFileShares.mockRejectedValue(
      new Error("Only the uploader or an admin can revoke this file's links"),
    );
    render(<ShareControls blobId={ID} contextId="app-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Revoke share links" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Only the uploader or an admin/,
    );
  });

  it("says so when the link cannot be copied", async () => {
    h.shareFile.mockResolvedValue({
      url: "https://node.example/x",
      expiresAt: 1,
    });
    writeText.mockRejectedValue(new Error("denied"));
    render(<ShareControls blobId={ID} contextId="app-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/denied/);
  });
});
