import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  ConfirmCancelled,
  ConfirmPromptBlocked,
  LoginRequired,
  SignUpRefused,
  type CalimeroClient,
  type PasskeyProvider,
  type SignUpPolicy,
} from "@calimero-network/mero-js";
import {
  PASSKEY_UNKNOWN_HERE_MESSAGE,
  PASSKEY_UNKNOWN_LEAD,
  PASSKEY_UNKNOWN_SIGN_UP_MESSAGE,
  PROMPT_BLOCKED_MESSAGE,
  SIGN_UP_CLOSED,
  SIGN_UP_INVITE_ONLY,
  SessionStore,
  resolveTarget,
  type KeyValueStorage,
} from "@calimero-apps/connect";

import { SIGN_UP_ON_NODE, SIGN_UP_ON_NODE_WAITING } from "./accountPage";
import { PasskeySignIn, type PasskeySignInApi } from "./PasskeySignIn";
import { isPasskeyCancel, usePasskeySession, type SessionDeps } from "./session";
import { withRoutes } from "@calimero-apps/connect/testing";

function memoryStorage(): KeyValueStorage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

function cancelled(): Error {
  const e = new Error("The operation either timed out or was not allowed.");
  e.name = "NotAllowedError";
  return e;
}

function fakeClient(over: Partial<Record<string, unknown>> = {}) {
  const client = {
    session: null as null | { accountId: string },
    signIn: vi.fn(async () => {
      client.session = { accountId: "acct-in" };
      return client.session;
    }),
    signUp: vi.fn(async () => {
      client.session = { accountId: "acct-new" };
      return client.session;
    }),
    signOut: vi.fn(async () => {
      client.session = null;
    }),
    useSession: vi.fn(),
    ...over,
  };
  return withRoutes(client);
}

function deps(client: ReturnType<typeof fakeClient>): SessionDeps {
  return {
    env: { DEV: true },
    makeClient: async () => client as unknown as CalimeroClient,
    passkey: () => ({}) as PasskeyProvider,
    storage: memoryStorage(),
  };
}

describe("usePasskeySession", () => {
  it("connects signed out, signs up without a name, and signs out", async () => {
    const client = fakeClient();
    const d = deps(client);
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));

    await act(() => result.current.signUp());
    expect(client.signUp).toHaveBeenCalledWith(expect.anything(), "");
    expect(result.current.session).toMatchObject({ status: "signed-in", accountId: "acct-new" });

    localStorage.setItem("calimero:feed:o1", JSON.stringify({ code: "c1" }));
    await act(() => result.current.signOut());
    expect(localStorage.getItem("calimero:feed:o1")).toBeNull();
    expect(result.current.session.status).toBe("signed-out");
  });

  it("is signed out before /auth/logout returns, and a sign-in right after waits for it", async () => {
    let finishLogout!: () => void;
    const client = fakeClient();
    client.signOut = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishLogout = () => {
            (client as { session: unknown }).session = null;
            resolve();
          };
        }),
    );
    const d = deps(client);
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));
    await act(() => result.current.signUp());

    let out!: Promise<void>;
    act(() => {
      out = result.current.signOut();
    });
    // No screen sees "signed-in" with a session the node is revoking.
    expect(result.current.session.status).toBe("signed-out");
    expect(client.signOut).toHaveBeenCalledTimes(1);

    let signIn!: Promise<void>;
    act(() => {
      signIn = result.current.signIn();
    });
    await Promise.resolve();
    expect(client.signIn).not.toHaveBeenCalled();

    await act(async () => {
      finishLogout();
      await out;
      await signIn;
    });
    expect(client.signIn).toHaveBeenCalledTimes(1);
    expect(result.current.session).toMatchObject({ status: "signed-in", accountId: "acct-in" });
  });

  it("says so when the cluster did not confirm a sign-out", async () => {
    const client = fakeClient();
    client.signOut = vi.fn(async () => Promise.reject(new Error("offline")));
    const d = deps(client);
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));
    await act(() => result.current.signUp());
    await act(() => result.current.signOut());
    expect(result.current.session.status).toBe("signed-out");
    expect(result.current.error).toContain("did not confirm");
  });

  it("treats a dismissed passkey prompt as a quiet cancel", async () => {
    const client = fakeClient({ signIn: vi.fn(async () => Promise.reject(cancelled())) });
    const d = deps(client);
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));

    await act(() => result.current.signIn());
    expect(result.current.error).toBeNull();
    expect(result.current.busy).toBe(false);
    expect(result.current.session.status).toBe("signed-out");
  });

  it("shows any other failure", async () => {
    const client = fakeClient({ signIn: vi.fn(async () => Promise.reject(new Error("node down"))) });
    const d = deps(client);
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));

    await act(() => result.current.signIn());
    expect(result.current.error).toContain("node down");
  });

  it("says a blocked prompt is blocked, not a quiet cancel", async () => {
    const notFocused = Object.assign(new Error("The document is not focused."), { name: "NotAllowedError" });
    const client = fakeClient({ signIn: vi.fn(async () => Promise.reject(new ConfirmPromptBlocked(notFocused))) });
    const d = deps(client);
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));

    await act(() => result.current.signIn());
    expect(result.current.error).toBe(PROMPT_BLOCKED_MESSAGE);
  });

  it("says a passkey the cluster does not know is unknown here, not 'Sign in first.'", async () => {
    const client = fakeClient({ signIn: vi.fn(async () => Promise.reject(new LoginRequired("unknown passkey"))) });
    const d = deps(client);
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));

    await act(() => result.current.signIn());
    expect(result.current.error).toBe(PASSKEY_UNKNOWN_HERE_MESSAGE);
  });

  it("is unconfigured when the target cannot be resolved", async () => {
    const d: SessionDeps = {
      ...deps(fakeClient()),
      env: { DEV: false, PROD: true, VITE_CALIMERO_CLUSTER: "eu-shared-1" },
    };
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("unconfigured"));
    expect(result.current.session).toMatchObject({ message: expect.stringMatching(/VITE_CALIMERO_MIN_RELEASE/) });
  });

  it("reports a listing page no cluster serves as its own status", async () => {
    const d: SessionDeps = { ...deps(fakeClient()), env: { DEV: false, PROD: true }, servedNodes: async () => null };
    const { result } = renderHook(() => usePasskeySession("test-app", d, { package: "com.example.test" }));
    await waitFor(() => expect(result.current.session.status).toBe("listing"));
    expect(result.current.session).toMatchObject({
      status: "listing",
      console: "https://cloud.calimero.network",
      package: "com.example.test",
      message: expect.stringMatching(/test-app's listing page/),
    });
  });

  it("connects a page the cluster serves without a cluster name in the build", async () => {
    const make = vi.fn(async () => fakeClient() as unknown as CalimeroClient);
    const d: SessionDeps = {
      ...deps(fakeClient()),
      makeClient: make,
      env: { DEV: false, PROD: true, VITE_CALIMERO_MIN_RELEASE: "2.3.136" },
      servedNodes: async () => ["https://n1.example"],
    };
    const { result } = renderHook(() => usePasskeySession("test-app", d, { package: "com.example.test" }));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));
    expect(make).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "cloud", nodes: ["https://n1.example"], minReleaseVersion: "2.3.136" }),
    );
  });
});

describe("restoring a stored session", () => {
  const STORED = { accountId: "acct-stored", sessionToken: "s", refreshToken: "r", expiresAt: 9e12 };

  /** A stored session for `test-app` on the dev target, and a client whose `/auth/me` is `me`. */
  function restoring(me: () => Promise<unknown>) {
    const storage = memoryStorage();
    const store = new SessionStore("test-app", resolveTarget({ DEV: true }), storage);
    store.save(STORED);
    const probe = vi.fn(me);
    const client = fakeClient({ me: probe });
    client.useSession = vi.fn((s) => {
      (client as { session: unknown }).session = s;
    });
    const fresh = fakeClient();
    const makeClient = vi.fn(async () => client as unknown as CalimeroClient);
    makeClient.mockResolvedValueOnce(client as unknown as CalimeroClient);
    makeClient.mockResolvedValueOnce(fresh as unknown as CalimeroClient);
    const d: SessionDeps = { env: { DEV: true }, makeClient, passkey: () => ({}) as PasskeyProvider, storage };
    return { d, probe, fresh, store };
  }

  it("signs out, with a fresh client, when the cluster no longer knows the session", async () => {
    const { d, probe, fresh, store } = restoring(async () => {
      throw new LoginRequired("401 UNAUTHENTICATED: unknown refresh token");
    });
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));
    expect(probe).toHaveBeenCalledTimes(1);
    expect(store.load()).toBeNull();
    expect(result.current.session).toMatchObject({ client: fresh });
  });

  it("stays signed in when the node cannot be reached", async () => {
    const { d, store } = restoring(async () => {
      throw new TypeError("Failed to fetch");
    });
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-in"));
    expect(result.current.session).toMatchObject({ accountId: "acct-stored" });
    expect(store.load()).toEqual(STORED);
  });

  it("is signed in once the node confirms the session", async () => {
    let answer!: () => void;
    const { d, probe, store } = restoring(() => new Promise<unknown>((r) => (answer = () => r({}))));
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    // No screen sees "signed-in" before the node said the session is good.
    expect(result.current.session.status).toBe("connecting");
    await act(async () => answer());
    await waitFor(() => expect(result.current.session).toMatchObject({ status: "signed-in", accountId: "acct-stored" }));
    expect(store.load()).toEqual(STORED);
  });
});

describe("isPasskeyCancel", () => {
  it("knows a cancel, also when wrapped", () => {
    expect(isPasskeyCancel(cancelled())).toBe(true);
    expect(isPasskeyCancel(new Error("wrapped", { cause: cancelled() }))).toBe(true);
    expect(isPasskeyCancel(new Error("other"))).toBe(false);
    expect(isPasskeyCancel(null)).toBe(false);
  });

  it("does not count a prompt the browser or a password manager blocked", () => {
    expect(isPasskeyCancel(new ConfirmCancelled(cancelled()))).toBe(true);
    // ConfirmPromptBlocked's cause is a NotAllowedError, which alone is a cancel.
    const notFocused = Object.assign(new Error("The document is not focused."), { name: "NotAllowedError" });
    expect(isPasskeyCancel(new ConfirmPromptBlocked(notFocused))).toBe(false);
    expect(isPasskeyCancel(notFocused)).toBe(false);
    expect(isPasskeyCancel(new Error("wrapped", { cause: new ConfirmPromptBlocked(notFocused) }))).toBe(false);
  });
});

describe("PasskeySignIn", () => {
  function api(over: Partial<PasskeySignInApi> = {}): PasskeySignInApi {
    return { busy: false, error: null, signIn: vi.fn(async () => {}), signUp: vi.fn(async () => {}), ...over };
  }

  it("continues with a passkey, or labels a new one and creates it", () => {
    const a = api();
    render(<PasskeySignIn api={a} />);
    expect(screen.getByText(/made for this cluster, in the Calimero console or any app on it/)).toBeTruthy();
    expect(screen.getByText(/made for other clusters do not work here/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("signin-passkey"));
    expect(a.signIn).toHaveBeenCalled();
    expect(screen.queryByTestId("signup-label")).toBeNull();
    fireEvent.click(screen.getByTestId("signup-passkey"));
    expect(a.signUp).not.toHaveBeenCalled();
    const field = screen.getByLabelText(/Label your passkey/);
    expect(field).toBe(screen.getByTestId("signup-label"));
    expect(document.activeElement).toBe(field);
    expect(screen.getByText(/So you can tell your passkeys apart, e\.g\. Work laptop/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("signup-create"));
    expect(a.signUp).toHaveBeenCalledWith("");
  });

  it("sends the label for the passkey only, and shows what it is saved as", () => {
    const a = api({ passkeyName: (l) => (l.trim() ? `${l.trim()} · ` : "") + "Sylence (local · fa1d)" });
    render(<PasskeySignIn api={a} />);
    fireEvent.click(screen.getByTestId("signup-passkey"));
    expect(screen.getByTestId("signup-passkey-name").textContent).toBe(
      "Saved in your password manager as: Sylence (local · fa1d)",
    );
    fireEvent.change(screen.getByTestId("signup-label"), { target: { value: "  Work laptop " } });
    expect(screen.getByTestId("signup-passkey-name").textContent).toBe(
      "Saved in your password manager as: Work laptop · Sylence (local · fa1d)",
    );
    fireEvent.click(screen.getByTestId("signup-create"));
    expect(a.signUp).toHaveBeenCalledWith("", { passkeyLabel: "Work laptop" });
  });

  it("with askName, also asks the account's name, which goes to the node and the label does not", () => {
    const a = api({ passkeyName: (l) => (l ? `${l} · ` : "") + "Calimero Home (local · fa1d)" });
    render(<PasskeySignIn api={a} askName />);
    fireEvent.click(screen.getByTestId("signup-passkey"));
    expect(document.activeElement).toBe(screen.getByTestId("signup-name"));
    fireEvent.change(screen.getByTestId("signup-name"), { target: { value: " Dee " } });
    expect(screen.getByTestId("signup-passkey-name").textContent).toContain("Dee · Calimero Home (local · fa1d)");
    fireEvent.change(screen.getByTestId("signup-label"), { target: { value: "Phone" } });
    expect(screen.getByTestId("signup-passkey-name").textContent).toContain("Phone · Calimero Home (local · fa1d)");
    fireEvent.click(screen.getByTestId("signup-create"));
    expect(a.signUp).toHaveBeenCalledWith("Dee", { passkeyLabel: "Phone" });
  });

  it("goes back from the label step without signing up", () => {
    const a = api();
    render(<PasskeySignIn api={a} />);
    fireEvent.click(screen.getByTestId("signup-passkey"));
    fireEvent.click(screen.getByTestId("signup-back"));
    expect(screen.queryByTestId("signup-label")).toBeNull();
    expect(screen.getByTestId("signin-passkey")).toBeTruthy();
    expect(a.signUp).not.toHaveBeenCalled();
  });

  it("creates at once with askLabel off, and asks nothing where no account can be made", () => {
    const a = api();
    const { unmount } = render(<PasskeySignIn api={a} askLabel={false} />);
    fireEvent.click(screen.getByTestId("signup-passkey"));
    expect(a.signUp).toHaveBeenCalledWith("");
    unmount();
    render(<PasskeySignIn api={api({ signUpAccess: "closed" })} />);
    fireEvent.click(screen.getByTestId("signup-passkey"));
    expect(screen.queryByTestId("signup-label")).toBeNull();
  });

  it("disables both while a ceremony runs and shows an error", () => {
    render(<PasskeySignIn api={api({ busy: true, error: "node down" })} />);
    expect((screen.getByTestId("signin-passkey") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("signup-passkey") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("node down");
  });
});

// The cluster's name and the four-character tag its passkeys' names carry (GET /sign-up).
const CLUSTER = { cluster: "eu-shared-1", passkeyTag: "k7q2" };
// What core's `GET /sign-up` answers for each policy.
const POLICY: Record<SignUpPolicy["policy"], SignUpPolicy> = {
  open: { policy: "open", orgInvites: true, signUpInvites: true, inviteRequired: false, ...CLUSTER },
  invite: { policy: "invite", orgInvites: true, signUpInvites: true, inviteRequired: true, ...CLUSTER },
  closed: { policy: "closed", orgInvites: false, signUpInvites: true, inviteRequired: true, ...CLUSTER },
  deployments: {
    policy: "deployments",
    orgInvites: true,
    signUpInvites: true,
    inviteRequired: true,
    deploymentRequired: true,
    ...CLUSTER,
  },
};

describe("sign-up policy", () => {
  /** A cluster with `policy` on which the person's passkey is unknown. */
  function cluster(policy: SignUpPolicy | "old-node") {
    const signUpPolicy = vi.fn(async () => policy);
    const client = fakeClient({
      signIn: vi.fn(async () => Promise.reject(new LoginRequired("unknown passkey"))),
      ...(policy === "old-node" ? {} : { signUpPolicy }),
    });
    return Object.assign(client, { policyReads: signUpPolicy });
  }

  function Panel({ d, invite }: { d: SessionDeps; invite?: () => string | null }) {
    const api = usePasskeySession("test-app", d, invite ? { invite } : {});
    return api.session.status === "signed-out" ? (
      <PasskeySignIn api={api} />
    ) : (
      <p data-testid="status">{api.session.status}</p>
    );
  }

  async function signInWithUnknownPasskey() {
    fireEvent.click(await screen.findByTestId("signin-passkey"));
    return screen.findByTestId("signin-error");
  }

  it("open: reads the policy once, points an unknown passkey at the one create button, and runs sign-up", async () => {
    const client = cluster(POLICY.open);
    render(<Panel d={deps(client)} />);
    expect((await screen.findByTestId("signup-passkey") as HTMLButtonElement).disabled).toBe(false);

    const error = await signInWithUnknownPasskey();
    expect(error.textContent).toBe(PASSKEY_UNKNOWN_SIGN_UP_MESSAGE);
    expect(screen.getAllByText(/create an account/i)).toHaveLength(1);
    // The message says "below": it sits above the create button.
    const create = screen.getByTestId("signup-passkey");
    expect(error.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(create);
    fireEvent.click(await screen.findByTestId("signup-create"));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("signed-in"));
    expect(client.signUp).toHaveBeenCalledWith(expect.anything(), "");
    expect(client.policyReads).toHaveBeenCalledTimes(1);
  });

  it("closed: an org invite cannot create an account, so it joins with a passkey and says why", async () => {
    const client = cluster(POLICY.closed);
    render(<Panel d={deps(client)} invite={() => "org-invite-token"} />);
    expect((await screen.findByTestId("signup-unavailable")).textContent).toBe(SIGN_UP_CLOSED);
    expect(screen.queryByTestId("signup-passkey")).toBeNull();
    expect(screen.getByTestId("signin-passkey").textContent).toBe("Join with your passkey");

    expect((await signInWithUnknownPasskey()).textContent).toBe(
      `${PASSKEY_UNKNOWN_LEAD} ${SIGN_UP_CLOSED}`,
    );
    expect(screen.queryByTestId("signup-passkey")).toBeNull();
    expect(client.signUp).not.toHaveBeenCalled();
  });

  it("closed, no invite: no sign-up up front, the reason shown", async () => {
    const client = cluster(POLICY.closed);
    render(<Panel d={deps(client)} />);
    await waitFor(() => expect((screen.getByTestId("signup-passkey") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTestId("signup-unavailable").textContent).toBe(SIGN_UP_CLOSED);
    fireEvent.click(screen.getByTestId("signup-passkey"));
    expect(client.signUp).not.toHaveBeenCalled();
  });

  it("invite without a token: invited people only, no sign-up", async () => {
    const client = cluster(POLICY.invite);
    render(<Panel d={deps(client)} invite={() => null} />);
    await waitFor(() => expect((screen.getByTestId("signup-passkey") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTestId("signup-unavailable").textContent).toBe(SIGN_UP_INVITE_ONLY);

    expect((await signInWithUnknownPasskey()).textContent).toBe(
      `${PASSKEY_UNKNOWN_LEAD} ${SIGN_UP_INVITE_ONLY}`,
    );
    expect(screen.getAllByTestId("signup-passkey")).toHaveLength(1);
    expect((screen.getByTestId("signup-passkey") as HTMLButtonElement).disabled).toBe(true);
  });

  it("invite with a token: creating the account is the first action, with the invite", async () => {
    const client = cluster(POLICY.invite);
    render(<Panel d={deps(client)} invite={() => "org-invite-token"} />);
    await waitFor(() => expect(client.policyReads).toHaveBeenCalled());
    expect(screen.queryByTestId("signup-unavailable")).toBeNull();

    fireEvent.click(await screen.findByTestId("signup-passkey"));
    fireEvent.click(await screen.findByTestId("signup-create"));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("signed-in"));
    expect(client.signIn).not.toHaveBeenCalled();
    expect(client.signUp).toHaveBeenCalledWith(expect.anything(), "", { invite: "org-invite-token" });
  });

  it("a node without GET /sign-up blocks nothing and keeps the general wording", async () => {
    const client = cluster("old-node");
    render(<Panel d={deps(client)} />);
    expect((await signInWithUnknownPasskey()).textContent).toBe(PASSKEY_UNKNOWN_HERE_MESSAGE);
    expect((screen.getByTestId("signup-passkey") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getAllByTestId("signup-passkey")).toHaveLength(1);
    expect(screen.queryByTestId("signup-unavailable")).toBeNull();
  });

  it("says why a sign-up the cluster refused was refused", async () => {
    const client = fakeClient({
      signUp: vi.fn(async () => Promise.reject(new SignUpRefused("sign-up is by invite only"))),
    });
    const d = deps(client);
    const { result } = renderHook(() => usePasskeySession("test-app", d));
    await waitFor(() => expect(result.current.session.status).toBe("signed-out"));
    await act(() => result.current.signUp());
    expect(result.current.error).toBe(SIGN_UP_INVITE_ONLY);
  });
});

describe("PasskeySignIn on a cluster", () => {
  it("opens the node's page with no label asked, and Cancel closes it", () => {
    const api = {
      busy: false,
      error: null,
      signIn: vi.fn(async () => {}),
      signUp: vi.fn(async () => {}),
      cancelSignUp: vi.fn(),
      signsUpOnNode: true,
      signUpAccess: "allowed" as const,
    };
    const { rerender } = render(<PasskeySignIn api={api} />);
    screen.getByText(SIGN_UP_ON_NODE);
    // In the click itself, or the browser blocks the window.
    fireEvent.click(screen.getByTestId("signup-passkey"));
    expect(api.signUp).toHaveBeenCalledWith("");
    rerender(<PasskeySignIn api={{ ...api, busy: true }} />);
    expect(screen.getByTestId("signup-passkey").textContent).toBe(SIGN_UP_ON_NODE_WAITING);
    fireEvent.click(screen.getByTestId("signup-cancel"));
    expect(api.cancelSignUp).toHaveBeenCalled();
  });
});
