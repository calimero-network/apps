import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalimeroError } from "@calimero-network/mero-js";
import { ShareDialog } from "./ShareDialog";
import { MAX_LINES, noteShare, resetShareCount, SHARES_PER_HOUR, type SourceLine } from "./lib/share";
import { ConsentKindMissing, type ConsentPopup, type CoreShareLinks } from "./lib/shareLinks";
import { fakeWorkspace, type Handler } from "./test/workspace";

/** Whether approvals go through the node's page (a session bound to Sylence's frontend). */
const bound = vi.hoisted(() => ({ onPage: false }));
vi.mock("./useShareConsent", () => ({ useApprovesOnPage: () => bound.onPage }));

const APP = "app-sylence-1";
const TOKEN = "pl_" + "T".repeat(43);
const ID = "0123456789abcdef0123456789abcdef";
const meeting = { id: "aa11", title: "Design crit", startedAt: "1764763200000", platform: "teams", recorder: "bob" };
const lines: SourceLine[] = [
  { seq: 3, startMs: 12_000, text: "The coral works in dark mode too.", label: "n:eve" },
  { seq: 1, startMs: 0, text: "Let's look at the new header.", label: "you" },
];
const names: Record<string, string> = { you: "John", "n:eve": "Eve" };

const shareRow = (over: Record<string, unknown> = {}) => ({
  id: ID,
  meetingId: "aa11",
  createdBy: "bob",
  createdAt: "1764763200000",
  expiresAt: "0",
  lines: 2,
  ...over,
});

beforeEach(() => resetShareCount());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  bound.onPage = false;
});

function setup({
  enabled = true,
  isOwner = false,
  me = "bob",
  from = lines,
  handlers = {},
  core,
}: {
  enabled?: boolean;
  isOwner?: boolean;
  me?: string;
  from?: SourceLine[];
  handlers?: Record<string, Handler>;
  core?: CoreShareLinks;
} = {}) {
  let on = enabled;
  let shares: ReturnType<typeof shareRow>[] = [];
  const fake = fakeWorkspace(
    {
      shareLinkStatus: () => (on ? { enabled: true, token: TOKEN } : { enabled: false, token: null }),
      listShares: () => shares,
      shareLines: () => {
        shares = [shareRow(), ...shares];
        return ID;
      },
      setShareLink: () => {
        on = true;
        return { enabled: true, token: TOKEN };
      },
      clearShareLink: () => {
        on = false;
        return "11".repeat(32);
      },
      stopSharing: (args) => {
        shares = shares.filter((s) => s.id !== args.shareId);
        return null;
      },
      ...handlers,
    },
    APP,
  );
  const coreLinks: CoreShareLinks = core ?? fakeCore();
  const onClose = vi.fn();
  const props = {
    meeting,
    lines: from,
    nameOf: (l: string) => names[l] ?? l,
    youName: "John",
    workspace: fake.workspace,
    appId: APP,
    me,
    isOwner,
    onClose,
    core: coreLinks,
    origin: "https://sylence.example.com",
    base: "/0.0.7/",
  };
  const view = render(<ShareDialog open {...props} />);
  const reopen = () => {
    view.rerender(<ShareDialog open={false} {...props} />);
    view.rerender(<ShareDialog open {...props} />);
  };
  return { ...fake, onClose, core: coreLinks, dialog: screen.getByTestId("share-dialog"), reopen, setShares: (s: typeof shares) => (shares = s) };
}

function fakeCore(over: Partial<CoreShareLinks> = {}): CoreShareLinks {
  return {
    viaConsentPage: vi.fn(async () => false),
    create: vi.fn(async () => ({ link: "11".repeat(32), token: TOKEN })),
    revoke: vi.fn(async () => {}),
    revokeOnConsentPage: vi.fn(async () => "consent" as const),
    ...over,
  };
}

const shareButton = () => screen.findByRole("button", { name: /^Share$/ });

describe("the share dialog", () => {
  it("previews the lines in call order, then stores them and shows a short link", async () => {
    const { dialog, sent } = setup();
    expect(within(dialog).getByRole("heading", { name: "Share 2 lines" })).toBeTruthy();
    expect(within(dialog).getByText(/stored in this workspace and anyone with the link can read them/)).toBeTruthy();
    const preview = within(dialog).getByRole("region", { name: "Preview of the shared page" });
    // Framed as the reader's page: its heading, platform and date.
    expect(within(preview).getByRole("heading", { name: "Design crit" })).toBeTruthy();
    expect(within(preview).getByText("Microsoft Teams")).toBeTruthy();
    const rows = within(preview).getAllByTestId("excerpt-line");
    expect(within(rows[0]!).getByText("John")).toBeTruthy();
    expect(within(rows[1]!).getByText("Eve")).toBeTruthy();
    expect(within(rows[1]!).getByText("0:12")).toBeTruthy();

    fireEvent.click(await within(dialog).findByLabelText("30 days"));
    fireEvent.click(within(dialog).getByLabelText("Timestamps"));
    fireEvent.click(await shareButton());
    const link = (await screen.findByTestId("share-link")) as HTMLInputElement;
    expect(link.value).toBe(`https://sylence.example.com/0.0.7/#/s/${APP}/${TOKEN}/${ID}`);
    expect(sent.find((s) => s.method === "shareLines")?.args).toEqual({
      meetingId: "aa11",
      seqs: [3, 1],
      includeNames: true,
      includeTimes: false,
      youName: "John",
      sharedBy: "",
      expiresInDays: 30,
    });
    // The new share is listed, with Stop sharing for whoever made it.
    const row = await screen.findByTestId("share-row");
    expect(within(row).getByText(/2 lines · by you/)).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Stop sharing" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("names speakers by number when names are left out", async () => {
    const { dialog } = setup();
    fireEvent.click(await within(dialog).findByLabelText("Speaker names"));
    const preview = within(dialog).getByRole("region", { name: "Preview of the shared page" });
    expect(within(preview).getByText("Speaker 1")).toBeTruthy();
    expect(within(preview).getByText("Speaker 2")).toBeTruthy();
    expect(within(preview).queryByText("Eve")).toBeNull();
  });

  it("rests the Share button for 3 seconds after a share", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { reopen, sent } = setup();
    fireEvent.click(await shareButton());
    await screen.findByTestId("share-link");
    reopen();
    const again = (await shareButton()) as HTMLButtonElement;
    expect(again.disabled).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(3_100);
    });
    await waitFor(() => expect((screen.getByRole("button", { name: /^Share$/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(sent.filter((s) => s.method === "shareLines")).toHaveLength(1);
  });

  it("stops at the hourly cap before asking the contract", async () => {
    for (let i = 0; i < SHARES_PER_HOUR; i++) noteShare();
    const { sent } = setup();
    fireEvent.click(await shareButton());
    expect((await screen.findByTestId("share-error")).textContent).toBe(`You have shared ${SHARES_PER_HOUR} times this hour. Try again later.`);
    expect(sent.some((s) => s.method === "shareLines")).toBe(false);
  });

  it("shows the contract's refusal in plain words", async () => {
    setup({
      handlers: {
        shareLines: () => {
          throw Object.assign(new Error("x"), { appCode: "Refused", fields: { message: "you keep 500 shares; stop some before sharing more" } });
        },
      },
    });
    fireEvent.click(await shareButton());
    expect((await screen.findByTestId("share-error")).textContent).toBe("You keep 500 shares; stop some before sharing more");
  });

  it("refuses more than the line limit", async () => {
    const many = Array.from({ length: MAX_LINES + 1 }, (_, i) => ({ seq: i, startMs: i * 1_000, text: `line ${i}`, label: "you" }));
    setup({ from: many });
    expect((await screen.findByTestId("share-too-long")).textContent).toMatch(/at most 500 lines; 501 are selected/);
    expect(((await shareButton()) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists what was shared from the meeting and stops a share", async () => {
    const second = setup({ me: "cy" });
    second.setShares([shareRow({ createdBy: "cy", expiresAt: "1765000000000" }), shareRow({ id: "ff".repeat(16), createdBy: "eve" })]);
    // Read again on open.
    second.reopen();
    const rows = await screen.findAllByTestId("share-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText(/until/)).toBeTruthy();
    // cy made the first; the second is eve's, and cy neither recorded the meeting nor owns the workspace.
    expect(within(rows[1]!).queryByRole("button", { name: "Stop sharing" })).toBeNull();
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Stop sharing" }));
    await waitFor(() => expect(screen.getAllByTestId("share-row")).toHaveLength(1));
    expect(second.sent.find((s) => s.method === "stopSharing")?.args).toEqual({ shareId: ID });
  });
});

describe("turning public sharing on", () => {
  it("lets the owner make the workspace's link with a passkey, then share", async () => {
    const { core, sent } = setup({ enabled: false, isOwner: true });
    const off = await screen.findByTestId("share-off");
    expect(within(off).getByText("Turn on public sharing first")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Share$/ })).toBeNull();
    fireEvent.click(within(off).getByRole("button", { name: /Turn on public sharing/ }));
    expect(await shareButton()).toBeTruthy();
    expect(core.create).toHaveBeenCalledWith(APP);
    expect(sent.find((s) => s.method === "setShareLink")?.args).toEqual({ link: "11".repeat(32), token: TOKEN, expiresAt: "0" });
    expect(screen.getByRole("button", { name: "Turn off public sharing" })).toBeTruthy();
  });

  it("takes the link back at core when the workspace does not record it", async () => {
    const { core } = setup({
      enabled: false,
      isOwner: true,
      handlers: {
        setShareLink: () => {
          throw Object.assign(new Error("x"), { appCode: "Forbidden", fields: { message: "only the workspace's owner may turn public sharing on or off" } });
        },
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /Turn on public sharing/ }));
    expect((await screen.findByTestId("share-error")).textContent).toMatch(/only the workspace's owner/i);
    expect(core.revoke).toHaveBeenCalledWith(APP, "11".repeat(32));
  });

  it("says when the organization does not allow public links", async () => {
    setup({
      enabled: false,
      isOwner: true,
      core: fakeCore({
        create: vi.fn(async () => {
          throw new CalimeroError(409, "PUBLIC_LINKS_OFF", "public links are off");
        }),
      }),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Turn on public sharing/ }));
    expect((await screen.findByTestId("share-error")).textContent).toBe(
      "Public links are off for this organization; its owner can allow them in Calimero Home.",
    );
  });

  it("tells anyone else that the owner has to turn it on", async () => {
    setup({ enabled: false, isOwner: false });
    const off = await screen.findByTestId("share-off");
    expect(within(off).getByText(/owner turns it on once/)).toBeTruthy();
    expect(within(off).queryByRole("button")).toBeNull();
  });

  it("lets the owner turn it off, revoking the link at core", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { core, sent } = setup({ isOwner: true });
    fireEvent.click(await screen.findByRole("button", { name: "Turn off public sharing" }));
    expect(await screen.findByTestId("share-off")).toBeTruthy();
    expect(sent.some((s) => s.method === "clearShareLink")).toBe(true);
    expect(core.revoke).toHaveBeenCalledWith(APP, "11".repeat(32));
    confirm.mockRestore();
  });

  it("on a session bound to Sylence's page, sends the owner to the consent page and records nothing yet", async () => {
    const core = fakeCore({ create: vi.fn(async () => "consent" as const) });
    const { sent } = setup({ enabled: false, isOwner: true, core });
    fireEvent.click(await screen.findByRole("button", { name: /Turn on public sharing/ }));
    expect(await screen.findByRole("button", { name: /Opening the approval page/ })).toBeTruthy();
    expect(core.create).toHaveBeenCalledWith(APP);
    expect(sent.some((s) => s.method === "setShareLink")).toBe(false);
    expect(screen.queryByTestId("share-error")).toBeNull();
  });

  it("changes nothing when the owner stays instead of going to the consent page", async () => {
    const core = fakeCore({ create: vi.fn(async () => "stayed" as const) });
    const { sent } = setup({ enabled: false, isOwner: true, core });
    const on = await screen.findByRole("button", { name: /Turn on public sharing/ });
    fireEvent.click(on);
    await waitFor(() => expect((on as HTMLButtonElement).disabled).toBe(false));
    expect(sent.some((s) => s.method === "setShareLink")).toBe(false);
    expect(screen.getByTestId("share-off")).toBeTruthy();
    expect(screen.queryByTestId("share-error")).toBeNull();
  });

  it("says plainly when the node cannot turn sharing on from here", async () => {
    const core = fakeCore({
      create: vi.fn(async () => {
        throw new ConsentKindMissing("createPublicLink");
      }),
    });
    setup({ enabled: false, isOwner: true, core });
    fireEvent.click(await screen.findByRole("button", { name: /Turn on public sharing/ }));
    expect((await screen.findByTestId("share-error")).textContent).toBe("This node can't turn on public sharing yet.");
  });

  it("on a bound session, turns it off on the consent page, revoking the workspace's link by its key", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const core = fakeCore({ viaConsentPage: vi.fn(async () => true) });
    const { sent } = setup({ isOwner: true, core });
    fireEvent.click(await screen.findByRole("button", { name: "Turn off public sharing" }));
    await waitFor(() => expect(core.revokeOnConsentPage).toHaveBeenCalledWith(APP, expect.stringMatching(/^[0-9a-f]{64}$/)));
    expect(confirm).not.toHaveBeenCalled();
    expect(sent.some((s) => s.method === "clearShareLink")).toBe(false);
    expect(core.revoke).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});

describe("approving on the node's page in a small window", () => {
  const URL = "https://node.example.com/consent/r1";
  function popupWindow() {
    const win = { closed: false, location: { href: "" }, close: vi.fn(() => void (win.closed = true)), focus: vi.fn() };
    return win;
  }

  it("opens the window from the click, shows the code while waiting, then records the approved link with no reload", async () => {
    bound.onPage = true;
    const win = popupWindow();
    const open = vi.spyOn(window, "open").mockReturnValue(win as unknown as Window);
    let decide: (d: unknown) => void = () => {};
    const create = vi.fn(async (_app: string, popup?: ConsentPopup) => {
      popup?.onStarted?.("ABC-123", URL);
      return new Promise<never>((resolve) => (decide = resolve as never));
    });
    const { sent } = setup({ enabled: false, isOwner: true, core: fakeCore({ create }) });
    fireEvent.click(await screen.findByRole("button", { name: /Turn on public sharing/ }));
    expect(open).toHaveBeenCalledWith("", "mero-consent", "popup,width=480,height=720");
    expect(create).toHaveBeenCalledWith(APP, expect.objectContaining({ win }));
    const waiting = await screen.findByTestId("share-approving");
    expect(waiting.textContent).toMatch(/Approve in the window that opened · code ABC-123/);
    fireEvent.click(within(waiting).getByRole("button", { name: "Open again" }));
    expect(win.location.href).toBe(URL);
    expect(win.focus).toHaveBeenCalled();

    await act(async () => decide({ decided: { kind: "createPublicLink", status: "approved", outcome: { link: "11".repeat(32), token: TOKEN } } }));
    expect(await shareButton()).toBeTruthy();
    expect(sent.find((s) => s.method === "setShareLink")?.args).toEqual({ link: "11".repeat(32), token: TOKEN, expiresAt: "0" });
    expect(screen.queryByTestId("share-approving")).toBeNull();
    expect(win.close).toHaveBeenCalled();
  });

  it("says it was not approved when the window is closed first", async () => {
    bound.onPage = true;
    vi.spyOn(window, "open").mockReturnValue(popupWindow() as unknown as Window);
    const core = fakeCore({ create: vi.fn(async () => ({ decided: { kind: "createPublicLink", status: "pending" } })) });
    const { sent } = setup({ enabled: false, isOwner: true, core });
    fireEvent.click(await screen.findByRole("button", { name: /Turn on public sharing/ }));
    expect((await screen.findByTestId("share-error")).textContent).toBe("Not approved. Public sharing stays off.");
    expect(sent.some((s) => s.method === "setShareLink")).toBe(false);
    expect(screen.getByTestId("share-off")).toBeTruthy();
    expect(screen.queryByTestId("share-approving")).toBeNull();
  });

  it("cancels the wait from the dialog", async () => {
    bound.onPage = true;
    vi.spyOn(window, "open").mockReturnValue(popupWindow() as unknown as Window);
    const create = vi.fn(
      (_app: string, popup?: ConsentPopup) =>
        new Promise<"stayed">((resolve) => popup?.signal?.addEventListener("abort", () => resolve("stayed"))),
    );
    setup({ enabled: false, isOwner: true, core: fakeCore({ create }) });
    fireEvent.click(await screen.findByRole("button", { name: /Turn on public sharing/ }));
    fireEvent.click(within(await screen.findByTestId("share-approving")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("share-approving")).toBeNull());
    expect(screen.queryByTestId("share-error")).toBeNull();
  });

  it("falls back to leaving for the consent page when the pop-up is blocked", async () => {
    bound.onPage = true;
    vi.spyOn(window, "open").mockReturnValue(null);
    const core = fakeCore({ create: vi.fn(async () => "consent" as const) });
    setup({ enabled: false, isOwner: true, core });
    fireEvent.click(await screen.findByRole("button", { name: /Turn on public sharing/ }));
    expect(await screen.findByRole("button", { name: /Opening the approval page/ })).toBeTruthy();
    expect(core.create).toHaveBeenCalledWith(APP);
    expect(screen.queryByTestId("share-approving")).toBeNull();
  });

  it("turns it off in the window and clears the workspace's link", async () => {
    bound.onPage = true;
    vi.spyOn(window, "open").mockReturnValue(popupWindow() as unknown as Window);
    const core = fakeCore({
      revokeOnConsentPage: vi.fn(async () => ({ decided: { kind: "revokePublicLink", status: "approved" } })),
    });
    const { sent } = setup({ isOwner: true, core });
    fireEvent.click(await screen.findByRole("button", { name: "Turn off public sharing" }));
    expect(await screen.findByTestId("share-off")).toBeTruthy();
    expect(core.revokeOnConsentPage).toHaveBeenCalledWith(
      APP,
      expect.stringMatching(/^[0-9a-f]{64}$/),
      expect.objectContaining({ win: expect.anything() }),
    );
    expect(core.viaConsentPage).not.toHaveBeenCalled();
    expect(sent.some((s) => s.method === "clearShareLink")).toBe(true);
    expect(core.revoke).not.toHaveBeenCalled();
  });
});
