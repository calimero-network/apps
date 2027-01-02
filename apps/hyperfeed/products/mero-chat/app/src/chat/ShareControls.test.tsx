import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  shareFile: vi.fn(),
  revokeFileShares: vi.fn(),
  readPublicLinks: vi.fn(),
  setPublicLinks: vi.fn(),
}));
vi.mock("../api/blobs", () => ({ shareFile: h.shareFile, revokeFileShares: h.revokeFileShares }));
vi.mock("../api/publicLinks", () => ({ readPublicLinks: h.readPublicLinks, setPublicLinks: h.setPublicLinks }));
vi.mock("../contexts/ToastContext", () => ({ useToast: () => ({ addToast: vi.fn() }) }));

import type { Role } from "../api/clientApi";
import { ChannelRoleContext } from "./ChannelRoleContext";
import ShareControls from "./ShareControls";

const role = { value: "User" as Role | null };
const renderControls = () =>
  render(
    <ChannelRoleContext.Provider value={role.value}>
      <ShareControls blobId={ID} contextId="app-1" />
    </ChannelRoleContext.Provider>,
  );

const ID = "ab".repeat(32);
const writeText = vi.fn();

beforeEach(() => {
  h.shareFile.mockReset();
  h.revokeFileShares.mockReset();
  h.readPublicLinks.mockReset().mockResolvedValue({ on: true, canChange: false });
  h.setPublicLinks.mockReset().mockResolvedValue(undefined);
  role.value = "User";
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});
afterEach(cleanup);

const copyButton = () =>
  waitFor(() => {
    const b = screen.getByRole("button", { name: "Copy share link" });
    expect((b as HTMLButtonElement).disabled).toBe(false);
    return b;
  });

describe("ShareControls", () => {
  it("keeps revoke off until the caller's role is read", () => {
    role.value = null;
    renderControls();
    const revoke = screen.getByRole("button", { name: "Withdraw my links" });
    expect(revoke).toHaveProperty("disabled", true);
    fireEvent.click(revoke);
    expect(h.revokeFileShares).not.toHaveBeenCalled();
  });

  it("copies a fresh link and says when public links do not work", async () => {
    h.shareFile.mockResolvedValue({
      url: "https://node.example/apps/a/public/getShared?args=x",
      expiresAt: 1,
    });
    renderControls();
    fireEvent.click(await copyButton());
    expect(await screen.findByRole("status")).toHaveTextContent(
      /only while the deployer allows public file links/,
    );
    expect(h.shareFile).toHaveBeenCalledWith(ID, "app-1");
    expect(writeText).toHaveBeenCalledWith(
      "https://node.example/apps/a/public/getShared?args=x",
    );
  });

  it("lets a member withdraw only their own links", async () => {
    h.revokeFileShares.mockResolvedValue(undefined);
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw my links" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Your links to this file withdrawn",
    );
    expect(h.revokeFileShares).toHaveBeenCalledWith(ID, "app-1");
  });

  it("lets an admin revoke every link of the file", async () => {
    role.value = "Admin";
    h.revokeFileShares.mockResolvedValue(undefined);
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Revoke all links" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "All links to this file revoked",
    );
  });

  it("says all links are revoked only once an admin's revoke succeeded", async () => {
    role.value = "Admin";
    h.revokeFileShares.mockRejectedValue(new Error("Only an admin"));
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Revoke all links" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Only an admin/);
    expect(screen.queryByText(/All links to this file revoked/)).toBeNull();
  });

  it("shows why a request was refused", async () => {
    h.shareFile.mockRejectedValue(
      new Error("Only someone who uploaded this file can share it"),
    );
    renderControls();
    fireEvent.click(await copyButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Only someone who uploaded this file/,
    );
  });

  it("says so when the link cannot be copied", async () => {
    h.shareFile.mockResolvedValue({
      url: "https://node.example/x",
      expiresAt: 1,
    });
    writeText.mockRejectedValue(new Error("denied"));
    renderControls();
    fireEvent.click(await copyButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(/denied/);
  });

  it("does not mint while public links are off, and turns them on for an admin", async () => {
    h.readPublicLinks.mockResolvedValue({ on: false, canChange: true });
    renderControls();
    expect(await screen.findByText("Public links are off for this conversation.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy share link" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(h.setPublicLinks).toHaveBeenCalledWith("app-1", true);
    expect(h.shareFile).not.toHaveBeenCalled();
  });

  it("asks a member to get the owner or an admin to turn them on", async () => {
    h.readPublicLinks.mockResolvedValue({ on: false, canChange: false });
    renderControls();
    expect(await screen.findByText(/off for this conversation. Ask the owner or an admin to turn them on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });
});
