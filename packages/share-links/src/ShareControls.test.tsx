import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ShareControls, type ShareControlsProps } from "./ShareControls";

const mint = vi.fn();
const revoke = vi.fn();
const writeText = vi.fn();

const renderControls = (props: Partial<ShareControlsProps> = {}) =>
  render(
    <ShareControls
      mint={mint}
      revoke={revoke}
      copiedNote="Link copied."
      revokeLabel="Withdraw links"
      revokedNote="Links withdrawn."
      {...props}
    />,
  );

beforeEach(() => {
  mint.mockReset();
  revoke.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(cleanup);

describe("ShareControls", () => {
  it("keeps revoke off while revokeDisabled", () => {
    renderControls({ revokeDisabled: true });
    const button = screen.getByRole("button", { name: "Withdraw links" });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(revoke).not.toHaveBeenCalled();
  });

  it("copies the minted url and says so", async () => {
    mint.mockResolvedValue("https://node.example/x");
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    expect((await screen.findByRole("status")).textContent).toBe("Link copied.");
    expect(writeText).toHaveBeenCalledWith("https://node.example/x");
  });

  it("shows the compact label", () => {
    renderControls({ compact: true });
    expect(screen.getByRole("button", { name: "Copy share link" }).textContent).toBe("Link");
  });

  it("says links are withdrawn only once revoke succeeded", async () => {
    revoke.mockResolvedValue(undefined);
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw links" }));
    expect((await screen.findByRole("status")).textContent).toBe("Links withdrawn.");
  });

  it("shows why a revoke was refused, not the success note", async () => {
    revoke.mockRejectedValue(new Error("Only an admin"));
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw links" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Only an admin/);
    expect(screen.queryByText("Links withdrawn.")).toBeNull();
  });

  it("shows why a mint was refused and copies nothing", async () => {
    mint.mockRejectedValue(new Error("Not yours"));
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Not yours/);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("says so when the link cannot be copied", async () => {
    mint.mockResolvedValue("https://node.example/x");
    writeText.mockRejectedValue(new Error("denied"));
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/denied/);
  });
});

describe("ShareControls with public links", () => {
  const off = (canChange: boolean): ShareControlsProps["publicLinks"] => ({
    state: { status: "ok", on: false, canChange },
    onTurnOn: vi.fn(),
  });

  it("does not mint while links are off, and offers Turn on to an owner", () => {
    const publicLinks = off(true);
    renderControls({ publicLinks });
    expect(screen.getByText("Public links are off for this workspace.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy share link" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(publicLinks!.onTurnOn).toHaveBeenCalled();
    expect(mint).not.toHaveBeenCalled();
  });

  it("names what the links are shared out of when off", () => {
    renderControls({ publicLinks: { ...off(false)!, place: "conversation" } });
    expect(
      screen.getByText("Public links are off for this conversation. Ask the owner or an admin to turn them on."),
    ).toBeTruthy();
  });

  it("tells a member to ask the owner or an admin", () => {
    renderControls({ publicLinks: off(false) });
    expect(
      screen.getByText("Public links are off for this workspace. Ask the owner or an admin to turn them on."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("behaves as before while links are on", async () => {
    mint.mockResolvedValue("https://node.example/x");
    renderControls({ publicLinks: { state: { status: "ok", on: true, canChange: false }, onTurnOn: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    expect((await screen.findByRole("status")).textContent).toBe("Link copied.");
  });

  it("keeps copy off until the switch is known", () => {
    renderControls({ publicLinks: { state: { status: "loading", on: false, canChange: false }, onTurnOn: vi.fn() } });
    expect(screen.getByRole("button", { name: "Copy share link" })).toHaveProperty("disabled", true);
  });

  it("falls back to copying when the switch could not be read", () => {
    renderControls({ publicLinks: { state: { status: "error", on: false, canChange: false }, onTurnOn: vi.fn() } });
    expect(screen.getByRole("button", { name: "Copy share link" })).toHaveProperty("disabled", false);
  });
});
