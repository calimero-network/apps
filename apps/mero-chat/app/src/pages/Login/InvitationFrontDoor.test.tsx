/**
 * An invitation link opened while signed out: the invitation is the page (not
 * the front door), and signing in from it brings up the join prompt at once.
 * Rendered the way App.tsx composes them: the prompt above the routes, the
 * signed-out landing below.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  let state = { status: "signed-out", message: null as string | null };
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
    myOrgs: vi.fn(),
  };
});

vi.mock("../../api/calimero", () => ({
  APP_PACKAGE: "com.calimero.chat",
  LISTING: {
    name: "Hyperfeed Chat",
    description: "",
    package: "p",
    dir: "mero-chat",
    dev: true,
  },
  useCalimero: () => {
    const s = useSyncExternalStore(h.subscribe, () => h.state);
    return {
      ...s,
      isAuthenticated: s.status === "signed-in",
      session: s.status === "signed-in" ? { status: "signed-in", client: {} } : null,
      isLoading: false,
      logout: vi.fn(),
    };
  },
  signIn: vi.fn(async () => h.set({ status: "signed-in" })),
  signUp: vi.fn(async () => h.set({ status: "signed-in" })),
  approveSignUp: vi.fn(),
  cancelSignUp: vi.fn(),
  signsUpHereOnNode: () => false,
  getAccountId: () => "acct-me",
  passkey: () => ({}),
}));
vi.mock("@calimero-network/mero-react", () => ({
  AcceptInviteDialog: (p: { open: boolean }) => (p.open ? <button type="button">Join workspace</button> : null),
}));
vi.mock("../../api/platform", () => ({ myOrgs: h.myOrgs, invalidate: vi.fn() }));
vi.mock("../../api/dataSource/groupApiDataSource", () => ({
  GroupApiDataSource: class {
    getGroupMetadata = vi.fn(async () => ({ data: null, error: null }));
  },
}));
vi.mock("../../utils/enterWorkspace", () => ({
  enterWorkspace: vi.fn(),
  enterJoinedWorkspaceForName: vi.fn(),
}));

import InvitationPrompt from "../../components/popups/InvitationPrompt";
import { useCalimero } from "../../api/calimero";
import { INVITATION_STORAGE_KEY } from "../../utils/invitation";
import { SignedOut } from "./index";

function Harness() {
  const { isAuthenticated } = useCalimero();
  return (
    <>
      <InvitationPrompt enabled={isAuthenticated} />
      <SignedOut />
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.set({ status: "signed-out", message: null });
  h.myOrgs.mockReset();
  h.myOrgs.mockResolvedValue([]);
});

describe("an invitation link opened while signed out", () => {
  it("shows the invitation as the page, not the front door", () => {
    localStorage.setItem(INVITATION_STORAGE_KEY, "tok-1");
    render(<Harness />);
    expect(screen.getByTestId("invitation-page")).toBeInTheDocument();
    expect(screen.getByText("You're invited")).toBeInTheDocument();
    expect(screen.getByTestId("signin-desc")).toHaveTextContent(
      "You've been invited to join the workspace in Hyperfeed Chat.",
    );
    expect(screen.getByTestId("signin-passkey")).toBeInTheDocument();
    expect(screen.getByTestId("signup-passkey")).toBeInTheDocument();
    expect(screen.queryByTestId("hyperfeed-door")).not.toBeInTheDocument();
  });

  it("signing in brings up the join prompt straight away", async () => {
    localStorage.setItem(INVITATION_STORAGE_KEY, "tok-1");
    render(<Harness />);
    fireEvent.click(screen.getByTestId("signin-passkey"));
    expect(
      await screen.findByRole("button", { name: /join workspace/i }),
    ).toBeInTheDocument();
    expect(localStorage.getItem(INVITATION_STORAGE_KEY)).toBe("tok-1");
  });

  it("Not now shows the front door and keeps the token", () => {
    localStorage.setItem(INVITATION_STORAGE_KEY, "tok-1");
    render(<Harness />);
    fireEvent.click(screen.getByTestId("invitation-not-now"));
    expect(screen.getByTestId("hyperfeed-door")).toBeInTheDocument();
    expect(screen.queryByTestId("invitation-page")).not.toBeInTheDocument();
    expect(localStorage.getItem(INVITATION_STORAGE_KEY)).toBe("tok-1");
  });

  it("without an invitation, it is the front door", () => {
    render(<Harness />);
    expect(screen.getByTestId("hyperfeed-door")).toBeInTheDocument();
    expect(screen.queryByTestId("invitation-page")).not.toBeInTheDocument();
  });
});
