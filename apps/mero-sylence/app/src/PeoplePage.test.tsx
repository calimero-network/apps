/**
 * Deleting the workspace from the People page, with its organization through
 * the node's consent page: the approval shows above the delete dialog.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, vi } from "vitest";
import { approvalAboveDialog } from "./test/deleteApproval";

const CLIENT = { session: {} };
const SOURCE = { package: "com.calimero.sylence" };
const AFTER = () => undefined;
vi.mock("./sessionContext", () => ({
  useSignedIn: () => ({ client: CLIENT, source: SOURCE, accountId: "acc", passkey: () => ({}), after: AFTER }),
  useSessionApi: () => ({ api: { session: {} } }),
}));
const MEMBERS = { people: ["acc"], roles: new Map([["acc", "owner"]]), names: new Map(), appOnly: false };
vi.mock("./names", () => ({
  useOrg: () => ({ org: "o1", members: MEMBERS, reload: () => {} }),
  useSpaceNames: () => ({ nameOf: () => null }),
  PersonName: ({ account }: { account: string }) => <>{account}</>,
}));
vi.mock("@calimero-network/mero-react", () => ({ InviteDialog: () => null }));
vi.mock("@calimero-apps/connect", async (orig) => ({
  ...(await orig<typeof import("@calimero-apps/connect")>()),
  appInviteTeams: async () => ({ teams: [], appOnly: false }),
}));
vi.mock("./useWorkspaceDeletion", async (orig) => ({
  ...(await orig<typeof import("./useWorkspaceDeletion")>()),
  useWorkspaceDeletion: () => ({ plan: { how: "org", org: "o1", orgName: "Product team" }, homeUrl: null, error: null }),
}));
const deleteWorkspace = vi.fn(async () => undefined);
vi.mock("./lib/manage", async (orig) => ({
  ...(await orig<typeof import("./lib/manage")>()),
  deleteWorkspace: (...a: unknown[]) => deleteWorkspace(...(a as [])),
}));
vi.mock("./useRecording", () => ({ forgetWorkspaceRecordings: vi.fn(async () => undefined) }));

import { PeoplePage } from "./PeoplePage";

afterEach(cleanup);

describe("deleting the workspace from the People page, with the node's approval", () => {
  const onLeft = vi.fn();
  approvalAboveDialog({
    client: CLIENT,
    open: async () => {
      onLeft.mockReset();
      render(<PeoplePage appId="a1" workspaceName="Standup" onLeft={onLeft} />);
      fireEvent.click(screen.getByTestId("delete-workspace"));
      expect(await screen.findByRole("heading", { name: "Delete Standup?" })).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Type Standup to confirm"), { target: { value: "Standup" } });
      fireEvent.click(within(screen.getByTestId("delete-workspace-dialog")).getByRole("button", { name: "Delete workspace" }));
    },
    kept: () => {
      expect(deleteWorkspace).not.toHaveBeenCalled();
      expect(onLeft).not.toHaveBeenCalled();
      expect(screen.getByRole("heading", { name: "Delete Standup?" })).toBeTruthy();
    },
  });
});
