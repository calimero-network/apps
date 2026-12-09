import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ revokeAllShares: vi.fn() }));
vi.mock("../api/blobs", () => h);

import RevokeAllLinks from "./RevokeAllLinks";

beforeEach(() => {
  h.revokeAllShares.mockReset();
});
afterEach(cleanup);

describe("RevokeAllLinks", () => {
  it("is offered to an admin only", () => {
    for (const role of ["User", "Mod", "Banned"] as const) {
      const { container } = render(
        <RevokeAllLinks contextId="app-1" role={role} />,
      );
      expect(container).toBeEmptyDOMElement();
    }
    render(<RevokeAllLinks contextId="app-1" role="Admin" />);
    expect(
      screen.getByRole("button", { name: "Revoke all links" }),
    ).toBeInTheDocument();
  });

  it("withdraws every link of the conversation", async () => {
    h.revokeAllShares.mockResolvedValue(undefined);
    render(<RevokeAllLinks contextId="app-1" role="Admin" />);
    fireEvent.click(screen.getByRole("button", { name: "Revoke all links" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "All share links revoked",
    );
    expect(h.revokeAllShares).toHaveBeenCalledWith("app-1");
  });

  it("shows why it was refused", async () => {
    h.revokeAllShares.mockRejectedValue(
      new Error("Only an admin can revoke every share link"),
    );
    render(<RevokeAllLinks contextId="app-1" role="Admin" />);
    fireEvent.click(screen.getByRole("button", { name: "Revoke all links" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Only an admin/);
  });
});
