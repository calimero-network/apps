// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EMBED_KEY } from "@calimero-apps/connect";
import { DocsPicker, PLACE_MS, type DocsPick, type DocsPickerProps } from "./DocsPicker";

const DOCS = "http://docs.test";
const env = { VITE_CALIMERO_APP_ORIGINS: JSON.stringify({ "com.calimero.mero-drive-docs": DOCS }) };
const opener = { postMessage: vi.fn() };
const offer = { docs: "d1", embed: "e1", org: "o1", document: "Plan" };

const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));
async function show(org: string | null, pick: DocsPick | null, onOffer = vi.fn()) {
  render(<DocsPicker target={null} org={org} pick={pick} hint="Open one." onOffer={onOffer} env={env} />);
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { origin: DOCS, source: opener as never, data: { type: "calimero:embed-offer", ...offer } }),
    );
  });
  await settle();
  return onOffer;
}
const add = () => screen.getByTestId<HTMLButtonElement>("docs-picker-confirm");

beforeEach(() => {
  sessionStorage.setItem(EMBED_KEY, "1");
  Object.defineProperty(window, "opener", { configurable: true, value: opener });
  vi.spyOn(window, "close").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

it("sends what is picked to the document that asked, tells it, and closes the tab", async () => {
  const send = vi.fn(async () => "Budget");
  const onOffer = await show("o1", { what: "A1:B2 of Budget", send });
  expect(onOffer).toHaveBeenCalledExactlyOnceWith(offer);
  expect(screen.getByText("Show in Plan")).toBeTruthy();
  fireEvent.click(add());
  await settle();
  expect(send).toHaveBeenCalledExactlyOnceWith(offer);
  expect(opener.postMessage).toHaveBeenLastCalledWith({ type: "calimero:embed-done", name: "Budget" }, DOCS);
  expect(window.close).toHaveBeenCalled();
  expect(sessionStorage.getItem(EMBED_KEY)).toBeNull();
});

it("keeps the tab, and tells the document nothing, when it could not be sent", async () => {
  await show("o1", { what: "A1", send: () => Promise.reject(new Error("Too large.")) });
  fireEvent.click(add());
  await settle();
  expect(screen.getByText(/Too large/)).toBeTruthy();
  expect(window.close).not.toHaveBeenCalled();
  expect(opener.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "calimero:embed-done" }), DOCS);
});

it("offers nothing of another organization, nor before something is open", async () => {
  await show("o2", { what: "A1", send: vi.fn() });
  expect(add().disabled).toBe(true);
  expect(screen.getByText(/another organization/)).toBeTruthy();
  cleanup();
  await show(null, null);
  expect(add().disabled).toBe(true);
  expect(screen.getByText("Open one.")).toBeTruthy();
});

it("shows nothing in a tab no document opened", () => {
  sessionStorage.clear();
  const { container } = render(<DocsPicker target={null} org={null} pick={null} hint="" env={env} />);
  expect(container.innerHTML).toBe("");
});

describe("an address pasted in a document", () => {
  const AT = "book-1/s1/A1:B2";
  const answers = () => opener.postMessage.mock.calls.map(([said]) => said).filter((said) => said.type === "calimero:embed-done");
  const offerFrom = (origin: string, source: unknown, at?: string, ask?: boolean) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { origin, source: source as never, data: { type: "calimero:embed-offer", ...offer, at, ask } }),
      );
    });
  const bar = (props: Partial<DocsPickerProps>) => (
    <DocsPicker target={null} org={null} pick={null} hint="Open one." env={env} {...props} />
  );
  const picking = () => ({ what: "A1:B2 of Budget", send: vi.fn(async () => "Budget") });

  it("is sent by itself once the page has that place open, and only once", async () => {
    const pick = picking();
    const { rerender } = render(bar({}));
    offerFrom(DOCS, opener, AT);
    await settle();
    expect(screen.queryByTestId("docs-picker-confirm")).toBeNull();
    // What else the page shows on its way there stays unsent.
    rerender(bar({ org: "o1", pick, place: null }));
    rerender(bar({ org: "o1", pick, place: "book-1/s1/" }));
    await settle();
    expect(pick.send).not.toHaveBeenCalled();
    rerender(bar({ org: "o1", pick, place: AT }));
    rerender(bar({ org: "o1", pick: { ...pick }, place: AT }));
    await settle();
    expect(pick.send).toHaveBeenCalledExactlyOnceWith({ ...offer, at: AT });
    expect(answers()).toEqual([{ type: "calimero:embed-done", name: "Budget" }]);
    expect(window.close).toHaveBeenCalled();
  });

  it("is not sent, and the document hears why", async () => {
    const pick = picking();
    for (const [props, why] of [
      [{ org: "o1", refusal: "You can only view it." }, /only view/],
      [{ org: "o2", pick, place: AT }, /another organization/],
      [{ org: "o1", place: AT, pick: { ...pick, send: () => Promise.reject(new Error("Too large.")) } }, /Too large/],
    ] as [Partial<DocsPickerProps>, RegExp][]) {
      sessionStorage.setItem(EMBED_KEY, "1");
      opener.postMessage.mockClear();
      render(bar(props));
      offerFrom(DOCS, opener, AT);
      await settle();
      expect(answers()).toEqual([{ type: "calimero:embed-done", failed: expect.stringMatching(why) }]);
      cleanup();
    }
    expect(pick.send).not.toHaveBeenCalled();
  });

  it("is asked about first when someone else left it in the document, and only it can be sent", async () => {
    const pick = picking();
    const { rerender } = render(bar({}));
    offerFrom(DOCS, opener, AT, true);
    await settle();
    expect(screen.getByText(/Opening what the document asks for/)).toBeTruthy();
    rerender(bar({ org: "o1", pick, place: "book-1/s1/" }));
    expect(add().disabled).toBe(true);
    rerender(bar({ org: "o1", pick, place: AT }));
    await settle();
    expect(pick.send).not.toHaveBeenCalled();
    expect(screen.getByText(/Everyone who can open the document sees it/)).toBeTruthy();
    fireEvent.click(add());
    await settle();
    expect(pick.send).toHaveBeenCalledExactlyOnceWith({ ...offer, at: AT, ask: true });
    expect(answers()).toEqual([{ type: "calimero:embed-done", name: "Budget" }]);
  });

  it("says so when the page never gets there", async () => {
    vi.useFakeTimers();
    render(bar({}));
    offerFrom(DOCS, opener, AT);
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(PLACE_MS));
    vi.useRealTimers();
    expect(answers()).toEqual([{ type: "calimero:embed-done", failed: "It took too long to open." }]);
  });

  it("shares nothing for an address opened without Docs, or by any other page", async () => {
    const pick = picking();
    const there = { org: "o1", pick, place: AT };
    render(bar(there));
    offerFrom("https://evil.test", opener, AT); // the opener, on another origin
    offerFrom(DOCS, { postMessage: vi.fn() }, AT); // Docs' origin, another window
    await settle();
    cleanup();
    Object.defineProperty(window, "opener", { configurable: true, value: null });
    render(bar(there));
    await settle();
    expect(screen.getByText(/did not answer/)).toBeTruthy();
    expect(pick.send).not.toHaveBeenCalled();
    expect(answers()).toEqual([]);
  });
});
