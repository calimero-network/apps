/**
 * Product-owner report: "when accepting an invite in chat the user logs in
 * and is asked to create a workspace instead of joining the organization
 * which issued the invite."
 *
 * Signed in, `/login` renders the workspace picker (`NamespaceEntryPopup`, a
 * full-screen overlay at z-index 99999) and App.tsx renders the invitation's
 * Join prompt (`InvitationPrompt`, a modal at z-index 20) beside it, so the
 * picker covered the invitation with "Create workspace". Rendered here the way
 * App.tsx composes them, with the real picker and prompt.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  let state = {
    status: "signed-out",
    message: null as string | null,
    accountId: null as string | null,
  };
  const listeners = new Set<() => void>();
  return {
    get state() {
      return state;
    },
    set(next: Partial<typeof state>) {
      state = { ...state, ...next };
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    listGroups: vi.fn(),
    myOrgs: vi.fn(),
    enterWorkspace: vi.fn(),
    enterJoinedWorkspaceForName: vi.fn(),
  };
});

vi.mock("../../api/calimero", () => ({
  LISTING: {
    name: "Calimero Chat",
    description: "",
    package: "p",
    dir: "mero-chat",
    dev: true,
  },
  useCalimero: () => {
    const s = useSyncExternalStore(h.subscribe, () => h.state);
    return {
      ...s,
      session: s.status === "signed-in" ? { status: "signed-in", client: {} } : null,
      isAuthenticated: s.status === "signed-in",
      isLoading: false,
      logout: vi.fn(),
    };
  },
  signIn: vi.fn(async () =>
    h.set({ status: "signed-in", accountId: "acct-me" }),
  ),
  signUp: vi.fn(async () =>
    h.set({ status: "signed-in", accountId: "acct-me" }),
  ),
  approveSignUp: vi.fn(),
  cancelSignUp: vi.fn(),
  signsUpHereOnNode: () => false,
  getAccountId: () => "acct-me",
  passkey: () => ({}),
}));
vi.mock("@calimero-network/mero-react", () => ({
  AcceptInviteDialog: (p: { open: boolean; onClose: () => void; onJoined: (j: { org: string }) => void }) =>
    p.open ? (
      <div>
        <button type="button" onClick={() => p.onJoined({ org: "org-inviter" })}>
          Join workspace
        </button>
        <button type="button" onClick={p.onClose}>
          Close
        </button>
      </div>
    ) : null,
}));
vi.mock("../../api/platform", () => ({ myOrgs: h.myOrgs, invalidate: vi.fn() }));
vi.mock("../../api/meroJsClient", () => ({ isDelegatedSession: () => true }));
vi.mock("../../contexts/ToastContext", () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));
vi.mock("../../api/dataSource/groupApiDataSource", () => ({
  GroupApiDataSource: class {
    listGroups = h.listGroups;
    getGroupMetadata = vi.fn(async () => ({ data: null, error: null }));
    resolveCurrentMemberIdentity = vi.fn(async () => ({
      data: null,
      error: null,
    }));
    setMemberMetadata = vi.fn(async () => ({ data: null, error: null }));
  },
}));
vi.mock("../../utils/enterWorkspace", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  enterWorkspace: h.enterWorkspace,
  enterJoinedWorkspaceForName: h.enterJoinedWorkspaceForName,
}));
vi.mock("@calimero-network/mero-design", () => ({
  Button: ({
    children,
    onClick,
  }: {
    children: React.ReactNode;
    onClick?: () => void;
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} />
  ),
}));
vi.mock("../landing/LandingPage", () => ({
  default: ({ onConnect }: { onConnect?: () => void }) => (
    <button type="button" onClick={onConnect}>
      Landing sign in
    </button>
  ),
}));

import InvitationPrompt from "../../components/popups/InvitationPrompt";
import { useCalimero } from "../../api/calimero";
import { INVITATION_STORAGE_KEY } from "../../utils/invitation";
import { markJoinedAwaitingName } from "../../utils/enterWorkspace";
import Login from "./index";

/** `/login` as App.tsx renders it: the prompt above the routes, then the page. */
function Harness() {
  const { isAuthenticated } = useCalimero();
  return (
    <MemoryRouter>
      <InvitationPrompt enabled={isAuthenticated} />
      <Login isAuthenticated={isAuthenticated} isConfigSet={isAuthenticated} />
    </MemoryRouter>
  );
}

/** The picker in any of its screens. */
function picker() {
  return (
    screen.queryByText("Welcome to Calimero Chat") ??
    screen.queryByText("Create workspace") ??
    screen.queryByText("Select workspace")
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.set({ status: "signed-out", message: null, accountId: null });
  h.enterWorkspace.mockReset();
  h.enterJoinedWorkspaceForName.mockReset();
  h.myOrgs.mockReset().mockResolvedValue([]);
  h.listGroups.mockReset().mockResolvedValue({ data: [], error: null });
});

describe("an invitation link, then signing in with an account that has no workspace", () => {
  it("offers the invitation's Join, not the picker's Create workspace", async () => {
    localStorage.setItem(INVITATION_STORAGE_KEY, "tok-1");
    render(<Harness />);
    fireEvent.click(screen.getByTestId("signin-passkey"));
    expect(
      await screen.findByRole("button", { name: /join workspace/i }),
    ).toBeInTheDocument();
    // Let the picker's load settle, if it was (wrongly) mounted.
    await act(async () => {});
    expect(picker()).toBeNull();
  });

  it("Join enters the inviting workspace, asking your name in it once", async () => {
    localStorage.setItem(INVITATION_STORAGE_KEY, "tok-1");
    render(<Harness />);
    fireEvent.click(screen.getByTestId("signin-passkey"));
    fireEvent.click(
      await screen.findByRole("button", { name: /join workspace/i }),
    );
    // Your name is per workspace: a new one has none for you yet.
    await vi.waitFor(() =>
      expect(h.enterJoinedWorkspaceForName).toHaveBeenCalledWith("org-inviter"),
    );
    expect(h.enterWorkspace).not.toHaveBeenCalled();
    expect(localStorage.getItem(INVITATION_STORAGE_KEY)).toBeNull();
    expect(picker()).toBeNull();
  });

  it("closing the dialog drops the invite, and only then does the picker offer Create workspace", async () => {
    localStorage.setItem(INVITATION_STORAGE_KEY, "tok-1");
    render(<Harness />);
    fireEvent.click(screen.getByTestId("signin-passkey"));
    await screen.findByRole("button", { name: /join workspace/i });
    expect(picker()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByText("Welcome to Calimero Chat")).toBeInTheDocument();
    expect(localStorage.getItem(INVITATION_STORAGE_KEY)).toBeNull();
  });

  it("without an invitation, the picker offers Create workspace", async () => {
    h.set({ status: "signed-in", accountId: "acct-me" });
    render(<Harness />);
    expect(await screen.findByText("Welcome to Calimero Chat")).toBeInTheDocument();
  });
});

describe("an invitation link, then a sign-up that joined in that step", () => {
  it("opens on the inviting workspace's name step, even before the node lists it", async () => {
    // What `signUp` leaves behind when the invite went with the sign-up.
    markJoinedAwaitingName("org-inviter");
    h.set({ status: "signed-in", accountId: "acct-me" });
    render(<Harness />);
    expect(
      await screen.findByText(/^Join Workspace org-in/),
    ).toBeInTheDocument();
    expect(picker()).toBeNull();
  });
});
