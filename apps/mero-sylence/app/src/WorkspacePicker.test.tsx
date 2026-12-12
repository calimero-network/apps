/**
 * Deleting a workspace from the picker, and from the extension's link
 * (`#/w/<appId>/delete`): through the node's consent page with its
 * organization, or not from here at all, never a call the node refuses.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDeletion } from "./lib/manage";
import { UnavailableError } from "@calimero-network/mero-js";
import { createWorkspaceInNewOrg } from "./lib/orgs";
import { approvalAboveDialog } from "./test/deleteApproval";

vi.mock("@calimero-network/mero-react", () => ({
  CreateWorkspaceDialog: ({ open, onCreated }: { open: boolean; onCreated: (v: { orgId: string; name: string; selfName: string }) => void }) =>
    open ? (
      <button type="button" onClick={() => onCreated({ orgId: "o9", name: "Design", selfName: "Eve" })}>
        Confirm create
      </button>
    ) : null,
}));
vi.mock("@calimero-apps/names", () => ({ lastUsedName: () => "", setOrgName: vi.fn(async () => undefined) }));
vi.mock("@calimero-apps/passkey", async (orig) => ({
  ...(await orig<typeof import("@calimero-apps/passkey")>()),
  reviewRelease: () => null,
  useResolvedSource: () => ({ source: null, pending: false }),
}));
vi.mock("./sessionContext", () => ({
  useSignedIn: () => ({ client: CLIENT, source: SOURCE, accountId: account.id, passkey: () => ({}), after: AFTER }),
}));
const CLIENT = { session: {} };
// Stable across renders, as the session context's are: new ones would read the list again.
const SOURCE = { package: "com.calimero.sylence" };
const AFTER = () => undefined;
/** The signed-in account: one this browser has not listed workspaces for yet has no list to fall back on. */
const account = { id: "acc" };
vi.mock("./lib/orgs", () => ({
  createWorkspaceInNewOrg: vi.fn(),
  inviteUrl: () => null,
  listOrgs: async () => [{ orgId: "o1", name: "Product team", role: "owner" }],
  listWorkspaces: () => listWorkspaces(),
}));
const WORKSPACES = [
  { appId: "a1", name: "Standup", org: "o1", owner: "acc" },
  { appId: "a2", name: "Sales", org: "o2", owner: "acc" },
];
const listWorkspaces = vi.fn(async () => WORKSPACES);
const deletion = { plan: null as WorkspaceDeletion | null, homeUrl: null as string | null, error: null as string | null };
const asked: unknown[] = [];
vi.mock("./useWorkspaceDeletion", async (orig) => ({
  ...(await orig<typeof import("./useWorkspaceDeletion")>()),
  useWorkspaceDeletion: (w: unknown) => {
    asked.push(w);
    return w ? deletion : { plan: null, homeUrl: null, error: null };
  },
}));
const deleteWorkspace = vi.fn(async () => undefined);
const deleteWorkspaceOrg = vi.fn(async (..._a: unknown[]): Promise<void> => undefined);
vi.mock("./lib/manage", async (orig) => ({
  ...(await orig<typeof import("./lib/manage")>()),
  deleteWorkspace: (...a: unknown[]) => deleteWorkspace(...(a as [])),
  deleteWorkspaceOrg: (...a: unknown[]) => deleteWorkspaceOrg(...a),
}));
vi.mock("./useRecording", () => ({ forgetWorkspaceRecordings: vi.fn(async () => undefined) }));

import { WorkspacePicker } from "./WorkspacePicker";

beforeEach(() => {
  account.id = "acc";
  listWorkspaces.mockReset();
  listWorkspaces.mockImplementation(async () => WORKSPACES);
  Object.assign(deletion, { plan: null, homeUrl: null, error: null });
  asked.length = 0;
  deleteWorkspace.mockClear();
  deleteWorkspaceOrg.mockClear();
});
afterEach(cleanup);

function typeName(name: string) {
  fireEvent.change(screen.getByLabelText(`Type ${name} to confirm`), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "Delete workspace" }));
}

describe("deleting a workspace from the picker", () => {
  it("the extension's link opens that workspace's dialog; its sole org goes through the consent page", async () => {
    deletion.plan = { how: "org", org: "o1", orgName: "Product team" };
    render(<WorkspacePicker onOpen={() => {}} deleteAppId="a1" onDeleteClosed={() => {}} />);
    expect(await screen.findByRole("heading", { name: "Delete Standup?" })).toBeTruthy();
    expect(asked).toContainEqual({ appId: "a1", org: "o1" });
    expect(screen.getByTestId("delete-org-note").textContent).toMatch(/“Product team” is deleted with it/);
    typeName("Standup");
    await waitFor(() => expect(deleteWorkspaceOrg).toHaveBeenCalledTimes(1));
    expect(deleteWorkspaceOrg.mock.calls[0]).toEqual([
      CLIENT,
      { appId: "a1", name: "Standup" },
      deletion.plan,
      expect.objectContaining({ confirm: expect.any(Function) }),
    ]);
    expect(deleteWorkspace).not.toHaveBeenCalled();
  });

  it("a shared org: no delete button, the way to Calimero Home instead", async () => {
    deletion.plan = { how: "elsewhere", why: "shared", org: "o1", orgName: "Product team" };
    deletion.homeUrl = "https://home.example/#/orgs/o1";
    const closed = vi.fn();
    render(<WorkspacePicker onOpen={() => {}} deleteAppId="a1" onDeleteClosed={closed} />);
    expect(await screen.findByTestId("delete-elsewhere")).toBeTruthy();
    // The dialog's content renders a commit before showModal opens it.
    const close = (await screen.findAllByRole("button", { name: "Close" })).at(-1)!;
    expect(screen.queryByRole("button", { name: "Delete workspace" })).toBeNull();
    expect(screen.getByTestId("delete-in-home")).toBeTruthy();
    fireEvent.click(close);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("unbound (a dev node): the direct delete, then the dialog closes", async () => {
    deletion.plan = { how: "direct" };
    const closed = vi.fn();
    render(<WorkspacePicker onOpen={() => {}} deleteAppId="a2" onDeleteClosed={closed} />);
    expect(await screen.findByRole("heading", { name: "Delete Sales?" })).toBeTruthy();
    typeName("Sales");
    await waitFor(() => expect(deleteWorkspace).toHaveBeenCalledWith(CLIENT, "a2"));
    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(deleteWorkspaceOrg).not.toHaveBeenCalled();
  });

  it("a link to a workspace not in the list says so", async () => {
    render(<WorkspacePicker onOpen={() => {}} deleteAppId="gone" />);
    expect((await screen.findByTestId("delete-missing")).textContent).toMatch(/deleted already/);
  });
});

describe("deleting a workspace that needs the node's approval, from the picker", () => {
  async function openFromMenu() {
    deletion.plan = { how: "org", org: "o1", orgName: "Product team" };
    const real = await vi.importActual<typeof import("./lib/manage")>("./lib/manage");
    deleteWorkspaceOrg.mockImplementationOnce((...a: unknown[]) => real.deleteWorkspaceOrg(...(a as Parameters<typeof real.deleteWorkspaceOrg>)));
    render(<WorkspacePicker onOpen={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "More for Standup" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Delete workspace/ }));
    expect(await screen.findByRole("heading", { name: "Delete Standup?" })).toBeTruthy();
    typeName("Standup");
  }

  approvalAboveDialog({
    client: CLIENT,
    open: openFromMenu,
    kept: () => {
      expect(deleteWorkspace).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "More for Standup" })).toBeTruthy();
    },
  });
});

describe("creating a workspace fails", () => {
  it("the error stays after the list reloads, until it is dismissed", async () => {
    const err = Object.assign(new Error("com.calimero.private-inference 0.1.6 is not installed here"), { status: 409, code: "USES_NOT_INSTALLED" });
    vi.mocked(createWorkspaceInNewOrg).mockRejectedValueOnce(err);
    render(<WorkspacePicker onOpen={() => {}} />);
    await screen.findByText("Standup");
    fireEvent.click(screen.getByTestId("start-workspace"));
    fireEvent.click(screen.getByRole("button", { name: "Confirm create" }));
    const toast = await screen.findByTestId("error-toast");
    expect(toast.textContent).toMatch(/workspace wasn't created/);
    expect(toast.textContent).toMatch(/not installed here/);
    // The list reloads after the failure; the error is still there.
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByTestId("error-toast")).toBeTruthy();
    expect(screen.queryByText(/Creating ‘/)).toBeNull();
    expect((screen.getByTestId("start-workspace") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("error-toast")).toBeNull();
  });
});

describe("creating a workspace", () => {
  it("blocks the picker with its steps until the workspace opens", async () => {
    let installing: (() => void) | undefined;
    let finish: (v: { appId: string; org: string }) => void = () => {};
    vi.mocked(createWorkspaceInNewOrg).mockImplementationOnce((_c, _s, _n, _o, _p, onInstall) => {
      installing = onInstall;
      return new Promise((r) => (finish = r));
    });
    const onOpen = vi.fn();
    render(<WorkspacePicker onOpen={onOpen} />);
    await screen.findByText("Standup");
    fireEvent.click(screen.getByTestId("start-workspace"));
    fireEvent.click(screen.getByRole("button", { name: "Confirm create" }));
    const overlay = await screen.findByTestId("creating-workspace");
    expect(within(overlay).getByRole("heading").textContent).toBe("Creating ‘Design’…");
    expect(within(overlay).getByText("Setting up the organization").getAttribute("aria-current")).toBe("step");
    expect((screen.getByTestId("start-workspace") as HTMLButtonElement).disabled).toBe(true);
    act(() => installing?.());
    expect(within(overlay).getByText(/^Installing/).getAttribute("aria-current")).toBe("step");
    await act(async () => finish({ appId: "a9", org: "o9" }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith({ appId: "a9", org: "o9", name: "Design" }));
    expect(screen.queryByText(/Creating ‘/)).toBeNull();
  });
});

describe("the workspace list fails to load", () => {
  it("says so with a retry, and does not greet a returning user as new", async () => {
    account.id = "acc-new";
    listWorkspaces.mockRejectedValueOnce(new UnavailableError("NETWORK", "the node could not be reached: fetch failed"));
    render(<WorkspacePicker onOpen={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/can't reach Sylence/i);
    expect(screen.queryByText("Get started")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Standup")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps showing the list it read last time", async () => {
    const first = render(<WorkspacePicker onOpen={() => {}} />);
    expect(await screen.findByText("Sales")).toBeTruthy();
    first.unmount();
    listWorkspaces.mockRejectedValueOnce(new UnavailableError("NETWORK", "down"));
    render(<WorkspacePicker onOpen={() => {}} />);
    expect((await screen.findByRole("status")).textContent).toMatch(/couldn't refresh/i);
    expect(screen.getByText("Sales")).toBeTruthy();
  });
});

describe("opening a workspace", () => {
  it("hands over its name with it, for the header to show before the workspace reads its own", async () => {
    const onOpen = vi.fn();
    vi.mocked(createWorkspaceInNewOrg).mockResolvedValueOnce({ appId: "a9", org: "o9" });
    render(<WorkspacePicker onOpen={onOpen} />);
    fireEvent.click(await screen.findByText("Standup"));
    expect(onOpen).toHaveBeenLastCalledWith({ appId: "a1", org: "o1", name: "Standup" });
    fireEvent.click(screen.getByTestId("start-workspace"));
    fireEvent.click(screen.getByRole("button", { name: "Confirm create" }));
    await waitFor(() => expect(onOpen).toHaveBeenLastCalledWith({ appId: "a9", org: "o9", name: "Design" }));
  });
});
