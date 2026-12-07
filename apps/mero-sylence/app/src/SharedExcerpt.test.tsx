import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { withRoutes } from "@calimero-apps/connect/testing";
import { CalimeroError } from "@calimero-network/mero-js";

type Handler = (args: Record<string, unknown>) => unknown;

// The visitor's own client: `useVisitor`, and the workspace's views on a fake transport.
const visitor = {
  handlers: {} as Record<string, Handler>,
  sent: [] as { method: string; args: Record<string, unknown> }[],
  useVisitor: vi.fn(async (_: { link: string; seed: Uint8Array }) => ({ link: "11".repeat(32) })),
};
function makeClient() {
  const answer = async (_app: string, method: string, args: Record<string, unknown> = {}) => {
    visitor.sent.push({ method, args });
    const handler = visitor.handlers[method];
    if (!handler) throw new Error(`no fake for ${method}`);
    return { index: 1, result: await handler(args), events: [] };
  };
  return Object.assign(withRoutes({ call: vi.fn(answer), view: vi.fn(answer) }), { useVisitor: visitor.useVisitor });
}
const makeClientSpy = vi.fn(async () => makeClient());

// Signed out, on a cluster.
vi.mock("./sessionContext", () => ({
  SessionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useSessionApi: () => ({
    api: { session: { status: "signed-out", target: { kind: "cloud", url: "https://cluster.example" } }, busy: false, error: null },
    deps: { makeClient: makeClientSpy },
  }),
  useMaybeSignedIn: () => null,
  useSignedIn: () => {
    throw new Error("signed out");
  },
}));
vi.mock("./SignIn", () => ({
  InvitationHost: ({ children }: { children: ReactNode }) => <>{children}</>,
  SignInModal: () => null,
  SignInPanel: () => null,
}));

const { App } = await import("./App");

const APP = "KTjVV79cWHJgWutwUiJLMA";
const TOKEN = "pl_" + "T".repeat(43);
const SHARE = "0123456789abcdef0123456789abcdef";
const address = `#/s/${APP}/${TOKEN}/${SHARE}`;

const head = {
  title: "Roadmap review",
  platform: "zoom",
  startedAt: "1764763200000",
  sharedAt: "1764766800000",
  sharedBy: "Sam",
  expiresAt: "0",
  speakers: ["Alex", "Sam Lee"],
  lines: 3,
};
const lines = [
  { voice: 0, startMs: 0, text: "Shall we look at the budget?" },
  { voice: 1, startMs: 61_000, text: "Yes, the BUDGET first." },
  { voice: 1, startMs: 75_000, text: "Then the roadmap." },
];

function serve(over: Partial<Record<string, Handler>> = {}) {
  visitor.handlers = {
    sharedExcerpt: () => head,
    sharedLines: (args) => lines.slice(args.offset as number, (args.offset as number) + (args.limit as number)),
    ...over,
  } as Record<string, Handler>;
}

beforeEach(() => {
  visitor.sent = [];
  visitor.useVisitor.mockClear();
  makeClientSpy.mockClear();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = "";
});

describe("the shared excerpt page", () => {
  it("reads the share as the link's visitor and shows who said what, branded", async () => {
    serve();
    window.location.hash = address;
    render(<App />);
    const page = await screen.findByTestId("shared-excerpt");
    expect(await within(page).findByRole("heading", { level: 1, name: "Roadmap review" })).toBeTruthy();

    // Its own client, as the visitor of this token, with this browser's seed.
    expect(makeClientSpy).toHaveBeenCalledTimes(1);
    expect(visitor.useVisitor).toHaveBeenCalledWith({ link: TOKEN, seed: expect.any(Uint8Array) });
    expect(localStorage.getItem("sylence/visitor-seed")).toMatch(/^[0-9a-f]{64}$/);
    expect(visitor.sent.map((s) => s.method)).toEqual(["sharedExcerpt", "sharedLines"]);
    expect(visitor.sent[0]!.args).toEqual({ shareId: SHARE });
    expect(visitor.sent[1]!.args).toEqual({ shareId: SHARE, offset: 0, limit: 200 });

    const rows = within(page).getAllByTestId("excerpt-line");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText("Alex")).toBeTruthy();
    expect(within(rows[0]!).getByText("0:00")).toBeTruthy();
    expect(within(rows[1]!).getByText("Sam Lee")).toBeTruthy();
    expect(within(rows[1]!).getByText("1:01")).toBeTruthy();
    expect(within(page).getByText("Shared by Sam")).toBeTruthy();
    expect(within(page).getByRole("img", { name: "Zoom" })).toBeTruthy();
    expect(document.title).toBe("Roadmap review · Sylence");

    // Branding, trust notes, the product and the footer.
    expect(within(page).getByRole("link", { name: "Sylence home" }).getAttribute("href")).toBe("#/home");
    expect(within(page).getByText("Recorded and transcribed with Sylence")).toBeTruthy();
    for (const t of ["Transcribed on the laptop", "Private on Calimero", "Only what was shared"]) {
      expect(within(page).getByRole("heading", { name: t })).toBeTruthy();
    }
    expect(within(page).getByText(/confidential \(TEE\) nodes/)).toBeTruthy();
    expect(within(page).getByRole("link", { name: /Start using Sylence/ }).getAttribute("href")).toBe("#/");
    expect(within(page).getByRole("link", { name: "Get the Chrome extension" }).getAttribute("href")).toBe("#/install");
    const foot = within(page).getByRole("navigation", { name: "Links" });
    expect(within(foot).getByRole("link", { name: "Calimero" }).getAttribute("href")).toBe("https://calimero.network");
    expect(within(foot).getByRole("link", { name: "Docs" }).getAttribute("href")).toBe("https://docs.calimero.network");
    expect(within(foot).getByRole("link", { name: "Sylence site" }).getAttribute("href")).toBe("#/home");
  });

  it("lifts the opening intro and shows the page when motion is allowed", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
    try {
      serve();
      window.location.hash = address;
      render(<App />);
      const page = await screen.findByTestId("shared-excerpt");
      expect(screen.getByTestId("share-intro")).toBeTruthy();
      // Past the intro's minimum and its exit, the page rises in rather than staying hidden.
      await vi.waitFor(() => expect(screen.queryByTestId("share-intro")).toBeNull(), { timeout: 5_000 });
      expect(page.className).toContain("risen");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("searches the lines by text or speaker, marks the matches and filters by speaker", async () => {
    serve();
    window.location.hash = address;
    render(<App />);
    await screen.findAllByTestId("excerpt-line");
    expect(screen.getByTestId("excerpt-count").textContent).toBe("3 lines");

    const search = screen.getByRole("searchbox", { name: "Search the lines" });
    fireEvent.change(search, { target: { value: "budget" } });
    expect(screen.getAllByTestId("excerpt-line")).toHaveLength(2);
    expect(screen.getByTestId("excerpt-count").textContent).toBe("2 of 3");
    expect([...document.querySelectorAll(".excerpt mark")].map((m) => m.textContent)).toEqual(["budget", "BUDGET"]);

    fireEvent.change(search, { target: { value: "sam" } });
    expect(screen.getAllByTestId("excerpt-line")).toHaveLength(2);

    fireEvent.keyDown(search, { key: "Escape" });
    expect((search as HTMLInputElement).value).toBe("");
    expect(screen.getAllByTestId("excerpt-line")).toHaveLength(3);

    const chips = within(screen.getByRole("group", { name: "Speakers" }));
    fireEvent.click(chips.getByRole("button", { name: "Sam Lee" }));
    expect(chips.getByRole("button", { name: "Sam Lee" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getAllByTestId("excerpt-line")).toHaveLength(1);
    expect(screen.getByTestId("excerpt-count").textContent).toBe("1 of 3");

    fireEvent.change(search, { target: { value: "roadmap" } });
    expect(screen.queryAllByTestId("excerpt-line")).toHaveLength(0);
    expect(screen.getByTestId("excerpt-empty").textContent).toMatch(/No lines match "roadmap"/);
    fireEvent.click(screen.getByRole("button", { name: "Show all lines" }));
    expect(screen.getAllByTestId("excerpt-line")).toHaveLength(3);
  });

  it("says a stopped, expired or unknown share no longer works, without asking the cluster twice", async () => {
    serve({
      sharedExcerpt: () => {
        throw Object.assign(new Error("app error"), { appCode: "Refused", fields: { message: "this link no longer works" } });
      },
    });
    window.location.hash = address;
    render(<App />);
    expect(await screen.findByRole("heading", { name: "This link no longer works" })).toBeTruthy();
    expect(screen.queryByTestId("share-retry")).toBeNull();
    expect(visitor.sent).toHaveLength(1);
  });

  it("asks to wait a minute after too many tries, and never retries on its own", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    let calls = 0;
    serve({
      sharedExcerpt: () => {
        calls += 1;
        if (calls === 1) throw new CalimeroError(429, "TOO_MANY_VISITS", "too many visits");
        return head;
      },
    });
    window.location.hash = address;
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Too many tries" })).toBeTruthy();
    expect(screen.getByText("Too many tries, wait a minute.")).toBeTruthy();
    const retry = screen.getByTestId("share-retry") as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    expect(retry.textContent).toMatch(/Try again in \d+s/);

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect((screen.getByTestId("share-retry") as HTMLButtonElement).disabled).toBe(true);
    expect(calls).toBe(1);
    act(() => {
      vi.advanceTimersByTime(31_000);
    });
    const ready = screen.getByTestId("share-retry") as HTMLButtonElement;
    expect(ready.disabled).toBe(false);
    expect(calls).toBe(1);
    fireEvent.click(ready);
    expect(await screen.findByRole("heading", { level: 1, name: "Roadmap review" })).toBeTruthy();
    expect(calls).toBe(2);
  });

  it("says when the address is incomplete, and asks nothing of the cluster", async () => {
    serve();
    window.location.hash = `#/s/${APP}/${TOKEN}`;
    render(<App />);
    expect(await screen.findByRole("heading", { name: "This link is incomplete" })).toBeTruthy();
    expect(makeClientSpy).not.toHaveBeenCalled();
  });

  it("opens in light mode whatever the system says, and remembers a switch to dark", async () => {
    serve();
    window.location.hash = address;
    render(<App />);
    await screen.findAllByTestId("excerpt-line");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    const toggle = screen.getByTestId("share-theme");
    expect(toggle.getAttribute("aria-label")).toBe("Switch to dark mode");
    fireEvent.click(toggle);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem("mero-sylence:theme")).toBe("dark");
    expect(screen.getByTestId("share-theme").getAttribute("aria-label")).toBe("Switch to light mode");
    fireEvent.click(screen.getByTestId("share-theme"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });
});
