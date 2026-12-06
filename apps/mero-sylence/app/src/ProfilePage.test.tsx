import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@calimero-apps/connect", () => ({ clusterName: () => null }));
vi.mock("@calimero-apps/passkey", () => ({ NodeShield: () => null }));
vi.mock("./sessionContext", () => ({
  useSignedIn: () => ({ accountId: "acc-1" }),
  useSessionApi: () => ({ api: { session: { status: "signed-out" } } }),
}));
vi.mock("./names", () => ({
  PersonName: () => null,
  useOrg: () => ({ org: null, members: null }),
  useSpaceNames: () => ({ nameOf: () => null, publish: () => undefined }),
}));
vi.mock("./lib/manage", () => ({ roleName: () => "" }));
vi.mock("./PlanCredits", () => ({ PlanCredits: () => null }));
vi.mock("./StoredModels", () => ({ StoredModels: () => null }));

import { ProfilePage } from "./ProfilePage";

afterEach(cleanup);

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
