import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { buildExcerpt, DEFAULT_INCLUDE, encodeExcerpt, toBase64Url } from "./lib/share";

// Signed out, no node: the session never connects.
vi.mock("./sessionContext", () => ({
  SessionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useSessionApi: () => ({ api: { session: { status: "signed-out" }, busy: false, error: null } }),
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
const { SharedExcerptPage } = await import("./SharedExcerpt");

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const meeting = { title: "Roadmap review", startedAt: "1764763200000", platform: "zoom" };
const names: Record<string, string> = { you: "Alex", "n:sam": "Sam" };
async function payload(lines: { startMs: number; text: string; label: string }[], include = DEFAULT_INCLUDE) {
  return encodeExcerpt(
    buildExcerpt({ meeting, lines, nameOf: (l) => names[l] ?? l, colorOf: (l) => (l === "you" ? 0 : 1), include }),
  );
}

describe("the shared excerpt page", () => {
  it("renders for a signed-out visitor at #/s/<payload>, with no node", async () => {
    window.location.hash = `#/s/${await payload([
      { startMs: 0, text: "Shall we start?", label: "you" },
      { startMs: 61_000, text: "Yes, the roadmap first.", label: "n:sam" },
    ])}`;
    render(<App />);
    const page = await screen.findByTestId("shared-excerpt");
    expect(await within(page).findByRole("heading", { level: 1, name: "Roadmap review" })).toBeTruthy();
    expect(within(page).getByText(/Shared from/)).toBeTruthy();
    expect(within(page).getByRole("img", { name: "Zoom" })).toBeTruthy();
    const lines = within(page).getAllByTestId("excerpt-line");
    expect(lines).toHaveLength(2);
    expect(within(lines[0]!).getByText("Alex")).toBeTruthy();
    expect(within(lines[0]!).getByText("0:00")).toBeTruthy();
    expect(within(lines[1]!).getByText("Sam")).toBeTruthy();
    expect(within(lines[1]!).getByText("1:01")).toBeTruthy();
    expect(within(lines[1]!).getByText("Yes, the roadmap first.")).toBeTruthy();
    const cta = within(page).getByRole("link", { name: /Get Sylence/ });
    expect(cta.getAttribute("href")).toBe("#/");
    expect(within(page).getByRole("heading", { name: "Record your own calls with Sylence" })).toBeTruthy();
    expect(document.title).toBe("Roadmap review · Sylence");
  });

  it("renders text literally: markup in a line is not HTML", async () => {
    const evil = '<img src=x onerror="alert(1)"><b>bold</b>';
    render(<SharedExcerptPage payload={await payload([{ startMs: 0, text: evil, label: "you" }])} />);
    const line = await screen.findByTestId("excerpt-line");
    expect(within(line).getByText(evil)).toBeTruthy();
    expect(line.querySelector("img, b")).toBeNull();
  });

  it("leaves out what the sender left out", async () => {
    render(
      <SharedExcerptPage
        payload={await payload([{ startMs: 5_000, text: "Hello", label: "you" }], {
          names: false,
          title: false,
          timestamps: false,
          platform: false,
        })}
      />,
    );
    const line = await screen.findByTestId("excerpt-line");
    expect(within(line).getByText("Speaker 1")).toBeTruthy();
    expect(within(line).queryByText("0:05")).toBeNull();
    expect(screen.queryByText("Roadmap review")).toBeNull();
    expect(screen.queryByRole("img", { name: "Zoom" })).toBeNull();
  });

  it("says when a link is broken", async () => {
    render(<SharedExcerptPage payload="zNotARealPayload" />);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("heading", { name: "This link does not open" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Get Sylence/ })).toBeTruthy();
  });

  it("says when a link comes from a newer Sylence", async () => {
    const newer = "j" + toBase64Url(new TextEncoder().encode(JSON.stringify({ v: 99, speakers: [], lines: [] })));
    render(<SharedExcerptPage payload={newer} />);
    expect(await screen.findByRole("heading", { name: "Made with a newer Sylence" })).toBeTruthy();
  });
});
