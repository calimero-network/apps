// The "Public links" row: on a board's settings only, and turning it on goes
// through the app's consent flow.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withRoutes } from "@calimero-apps/connect/testing";
import { boardAnswering } from "../test/board";

const readPublicLinks = vi.fn();
const setPublicLinks = vi.fn();

vi.mock("../api/rpc", () =>
  withRoutes({
    getNodeIdentity: vi.fn().mockResolvedValue({ accountId: "a".repeat(64) }),
    listGroupMembers: vi.fn().mockResolvedValue({ members: [], teeMembers: [] }),
    design: boardAnswering([]),
    updateMemberRole: vi.fn(),
    removeTeamMember: vi.fn(),
    readTeam: vi.fn().mockResolvedValue({ name: "", roles: new Map(), names: new Map() }),
    setTeamName: vi.fn(),
  }),
);
vi.mock("../api/client", () => ({ peekApi: () => ({}) }));
vi.mock("../api/publicLinks", () => ({
  readPublicLinks: (...a: unknown[]) => readPublicLinks(...a),
  setPublicLinks: (...a: unknown[]) => setPublicLinks(...a),
}));
vi.mock("../contexts/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const SettingsSection = (await import("./SettingsSection")).default;

afterEach(() => {
  cleanup();
  readPublicLinks.mockReset();
  setPublicLinks.mockReset();
});

describe("SettingsSection - public links", () => {
  it("turns public links on for an owner, then reads the switch again", async () => {
    readPublicLinks.mockResolvedValueOnce({ on: false, canChange: true }).mockResolvedValueOnce({ on: true, canChange: true });
    setPublicLinks.mockResolvedValue(undefined);
    render(<SettingsSection type="project" id="board-1" name="Board" />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    expect(setPublicLinks).toHaveBeenCalledWith("board-1", true);
    expect(await screen.findByRole("button", { name: "Turn off" })).toBeTruthy();
  });

  it("is not on a team's settings", async () => {
    render(<SettingsSection type="team" id="ns1" name="Team" />);
    await screen.findByTestId("settings-section-team");
    expect(screen.queryByText("Public links")).toBeNull();
    expect(readPublicLinks).not.toHaveBeenCalled();
  });
});
