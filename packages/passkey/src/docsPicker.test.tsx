// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EMBED_KEY } from "@calimero-apps/connect";
import { DocsPicker, type DocsPick } from "./DocsPicker";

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
