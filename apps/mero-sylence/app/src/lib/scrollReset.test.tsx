import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { screenKey, useScrollReset } from "./scrollReset";

afterEach(() => vi.restoreAllMocks());

describe("starting each screen at the top", () => {
  it("names a screen by sign-in, page and meeting, not by the line in it", () => {
    expect(screenKey(false, { page: "home" })).not.toBe(screenKey(true, { page: "home" }));
    expect(screenKey(true, { page: "meeting", id: "a" })).not.toBe(screenKey(true, { page: "meeting", id: "b" }));
    expect(screenKey(true, { page: "meeting", id: "a", seq: 4 })).toBe(screenKey(true, { page: "meeting", id: "a" }));
    expect(screenKey(true, { page: "folder", id: "a" })).not.toBe(screenKey(true, { page: "folder", id: "b" }));
    // A collection's tabs are one screen.
    expect(screenKey(true, { page: "folder", id: "a", tab: "brief" })).toBe(screenKey(true, { page: "folder", id: "a" }));
  });

  it("scrolls to the top when the screen changes, such as signing in from far down the landing page", () => {
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    const { rerender } = renderHook(({ k }) => useScrollReset(k), { initialProps: { k: "out:home:" } });
    expect(scroll).not.toHaveBeenCalled();
    rerender({ k: "out:home:" });
    expect(scroll).not.toHaveBeenCalled();
    rerender({ k: "in:meetings:" });
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
  });
});
