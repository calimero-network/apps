import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeleteWorkspaceDialog } from "./DeleteWorkspaceDialog";

describe("DeleteWorkspaceDialog", () => {
  afterEach(cleanup);

  it("deletes only once the workspace's name is typed back", () => {
    const onConfirm = vi.fn();
    render(<DeleteWorkspaceDialog name="Testing" open busy={false} onCancel={() => {}} onConfirm={onConfirm} />);
    const del = screen.getByRole("button", { name: "Delete workspace" });
    expect(del).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Type Testing to confirm"), { target: { value: "Test" } });
    expect(del).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Type Testing to confirm"), { target: { value: "Testing" } });
    expect(del).toHaveProperty("disabled", false);
    fireEvent.click(del);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("does not close while the delete runs", () => {
    const onCancel = vi.fn();
    render(<DeleteWorkspaceDialog name="Testing" open busy onCancel={onCancel} onConfirm={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Deleting…" })).toHaveProperty("disabled", true);
  });

  it("says plainly that its organization goes with it, and that it holds nothing else", () => {
    render(
      <DeleteWorkspaceDialog
        name="Testing"
        open
        busy={false}
        plan={{ how: "org", org: "o1", orgName: "Product team" }}
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );
    const note = screen.getByTestId("delete-org-note").textContent ?? "";
    expect(note).toMatch(/Its organization “Product team” is deleted with it/);
    expect(note).toMatch(/holds nothing else/);
    expect(screen.getByRole("button", { name: "Delete workspace" })).toBeTruthy();
  });

  it("not from here: why and where instead, and no delete button", () => {
    render(
      <DeleteWorkspaceDialog
        name="Testing"
        open
        busy={false}
        plan={{ how: "elsewhere", why: "shared", org: "o1", orgName: "Acme" }}
        homeUrl="https://home.example/1.0.0/#/orgs/o1"
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByTestId("delete-elsewhere").textContent).toMatch(/shares its organization “Acme” with other workspaces or apps/);
    expect(screen.getByTestId("delete-in-home").getAttribute("href")).toBe("https://home.example/1.0.0/#/orgs/o1");
    expect(screen.queryByRole("button", { name: "Delete workspace" })).toBeNull();
    expect(screen.queryByLabelText(/to confirm/)).toBeNull();
  });

  it("not the owner: only the organization's owner can delete it", () => {
    render(
      <DeleteWorkspaceDialog
        name="Testing"
        open
        busy={false}
        plan={{ how: "elsewhere", why: "notOwner", org: "o1", orgName: "Acme" }}
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByTestId("delete-elsewhere").textContent).toMatch(/only the organization's owner/);
    expect(screen.queryByRole("button", { name: "Delete workspace" })).toBeNull();
  });

  it("while it checks, no delete button yet", () => {
    render(<DeleteWorkspaceDialog name="Testing" open busy={false} plan={null} onCancel={() => {}} onConfirm={() => {}} />);
    expect(screen.getByText("Checking what goes with it…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete workspace" })).toBeNull();
  });
});
