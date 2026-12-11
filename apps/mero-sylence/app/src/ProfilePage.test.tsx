import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const names = vi.hoisted(() => ({ current: null as string | null, org: null as string | null, reload: vi.fn() }));
const save = vi.hoisted(() => vi.fn());

vi.mock("@calimero-apps/connect", () => ({ clusterName: () => null }));
vi.mock("@calimero-apps/passkey", () => ({ NodeShield: () => null }));
vi.mock("./sessionContext", () => ({
  useSignedIn: () => ({ accountId: "acc-1", client: {}, source: "bundle" }),
  useSessionApi: () => ({ api: { session: { status: "signed-out" } } }),
}));
vi.mock("@calimero-apps/names", () => ({ lastUsedName: () => "" }));
vi.mock("./names", () => ({
  useOrg: () => ({ org: names.org, members: null, reload: names.reload }),
  useSpaceNames: () => ({ nameOf: () => names.current }),
}));
vi.mock("./lib/orgs", () => ({ saveNameToWorkspaces: save }));
vi.mock("./lib/manage", () => ({ roleName: () => "" }));
vi.mock("./PlanCredits", () => ({ PlanCredits: () => null }));
vi.mock("./StoredModels", () => ({ StoredModels: () => null }));
vi.mock("./Usage", () => ({ Usage: () => null }));

import { ProfilePage } from "./ProfilePage";

afterEach(cleanup);

beforeEach(() => {
  names.current = null;
  names.org = null;
  names.reload.mockReset();
  save.mockReset();
});

describe("profile back link", () => {
  it("goes back to the open workspace by name", () => {
    const onBack = vi.fn();
    render(<ProfilePage workspaceName="Design team" onBack={onBack} onLogout={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Back to Design team" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("goes to the workspace picker when no workspace is open", () => {
    const onBack = vi.fn();
    render(<ProfilePage workspaceName={null} onBack={onBack} onLogout={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Your workspaces" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("names an unnamed workspace plainly", () => {
    render(<ProfilePage workspaceName="" onBack={() => undefined} onLogout={() => undefined} />);
    expect(screen.getByRole("button", { name: "Back to your workspace" })).toBeTruthy();
  });
});

describe("profile name", () => {
  const page = (workspaceName: string | null = "Design team") =>
    render(<ProfilePage workspaceName={workspaceName} onBack={() => undefined} onLogout={() => undefined} />);
  const input = () => screen.getByLabelText(/Your name, up to 60 characters/) as HTMLInputElement;

  it("sets a name for the first time, in every workspace", async () => {
    names.org = "org-1";
    save.mockResolvedValue({ saved: ["Design team", "Sales"], failed: [] });
    page();
    expect(screen.getByText("No name set yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set your name" }));
    fireEvent.change(input(), { target: { value: "  John Smith  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved in Design team and Sales.")).toBeTruthy();
    expect(save).toHaveBeenCalledWith({}, "bundle", "acc-1", "John Smith", { org: "org-1", name: "Design team" });
    expect(screen.getByRole("heading", { name: "John Smith" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(names.reload).toHaveBeenCalled();
  });

  it("edits the saved name, starting from it", async () => {
    names.current = "Eve";
    save.mockResolvedValue({ saved: ["Design team"], failed: [] });
    page();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(input().value).toBe("Eve");
    fireEvent.change(input(), { target: { value: "Eve Lee" } });
    fireEvent.submit(input().form!);
    expect(await screen.findByRole("heading", { name: "Eve Lee" })).toBeTruthy();
  });

  it("cancels without saving", () => {
    names.current = "Eve";
    page();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(input(), { target: { value: "Someone else" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Eve" })).toBeTruthy();
  });

  it("refuses an empty or too-long name", () => {
    page();
    fireEvent.click(screen.getByRole("button", { name: "Set your name" }));
    fireEvent.change(input(), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert").textContent).toBe("Enter a name.");
    fireEvent.change(input(), { target: { value: "x".repeat(61) } });
    expect(screen.getByRole("alert").textContent).toBe("Use 60 characters or fewer.");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(input(), { target: { value: "x".repeat(60) } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps the form open with an error when the save fails", async () => {
    save.mockResolvedValue({ saved: [], failed: ["Design team"] });
    page();
    fireEvent.click(screen.getByRole("button", { name: "Set your name" }));
    fireEvent.change(input(), { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Your name wasn't saved. Try again.");
    expect(input().value).toBe("Sam");
    expect(screen.queryByRole("heading", { name: "Sam" })).toBeNull();
  });

  it("says which workspaces missed it when only some saved", async () => {
    save.mockResolvedValue({ saved: ["Design team"], failed: ["Sales"] });
    page();
    fireEvent.click(screen.getByRole("button", { name: "Set your name" }));
    fireEvent.change(input(), { target: { value: "Alex" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Saved in Design team, but not in Sales. Try again."));
  });

  it("keeps the name in this browser when there is no workspace yet", async () => {
    save.mockResolvedValue({ saved: [], failed: [] });
    page(null);
    fireEvent.click(screen.getByRole("button", { name: "Set your name" }));
    fireEvent.change(input(), { target: { value: "Alex" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved on this browser. It is used when you create a workspace.")).toBeTruthy();
    expect(save).toHaveBeenCalledWith({}, "bundle", "acc-1", "Alex", { org: null, name: null });
  });
});
