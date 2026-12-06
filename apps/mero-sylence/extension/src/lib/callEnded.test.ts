// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { callEnded, leftCall, saysEnded } from "./callEnded";

const MEET = "https://meet.google.com/abc-defg-hij";

describe("telling that a recorded call ended", () => {
  it("reads each platform's ended screen", () => {
    expect(saysEnded("meet", "You left the meeting\nRejoin  Return to home screen")).toBe(true);
    expect(saysEnded("teams", "The call has ended")).toBe(true);
    expect(saysEnded("zoom", "This meeting has been ended by host")).toBe(true);
    expect(saysEnded("meet", "Alex is presenting")).toBe(false);
    expect(saysEnded("other", "you left the meeting")).toBe(false);
  });

  it("reads it from the page, but not from a full meeting page whose chat quotes the words", () => {
    document.body.innerHTML = "<h1>You left the meeting</h1><button>Rejoin</button>";
    expect(callEnded(document, MEET)).toBe(true);
    document.body.innerHTML = `<div>${"chat line ".repeat(500)}you left the meeting</div>`;
    expect(callEnded(document, MEET)).toBe(false);
    document.body.innerHTML = "<h1>You left the meeting</h1>";
    expect(callEnded(document, "https://example.com/")).toBe(false);
  });

  it("knows the tab left the call when its address moves on", () => {
    expect(leftCall(MEET, "https://meet.google.com/")).toBe(true);
    expect(leftCall(MEET, "https://meet.google.com/xyz-abcd-efg")).toBe(true);
    expect(leftCall(MEET, "https://www.google.com/")).toBe(true);
    expect(leftCall(MEET, `${MEET}?authuser=0`)).toBe(false);
    expect(leftCall(MEET, `${MEET}/`)).toBe(false);
    // Teams moves its address within a call.
    expect(leftCall("https://teams.microsoft.com/v2/a", "https://teams.microsoft.com/v2/b")).toBe(false);
    expect(leftCall("https://meet.google.com/", "https://example.com/")).toBe(false);
  });
});

describe("EndWatch: the call is over in any page language", () => {
  it("a Meet page that showed people and then none for a few seconds is over", async () => {
    const { EndWatch, NO_TILES_MS } = await import("./callEnded");
    const w = new EndWatch();
    expect(w.update(0, 3, false)).toBe(false);
    expect(w.update(1_000, 0, false)).toBe(false);
    expect(w.update(1_000 + NO_TILES_MS, 0, false)).toBe(true);
    // Back in the call (rejoined): not over any more.
    expect(w.update(1_000 + NO_TILES_MS + 500, 2, false)).toBe(false);
  });

  it("a page still joining (no tile yet) is not over; its ended words still count", async () => {
    const { EndWatch, NO_TILES_MS } = await import("./callEnded");
    const w = new EndWatch();
    expect(w.update(0, 0, false)).toBe(false);
    expect(w.update(NO_TILES_MS * 3, 0, false)).toBe(false);
    expect(w.update(NO_TILES_MS * 4, 0, true)).toBe(true);
  });
});
