// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { RESEND_MS, useBoardEmbeds } from "./useBoardEmbeds";

const h = vi.hoisted(() => ({
  hear: new Set<(app: string) => void>(),
  board: { listEmbeds: vi.fn(), sendEmbed: vi.fn(), stopEmbed: vi.fn(), listEmbedLinks: vi.fn(), makeEmbedLink: vi.fn(), updateLinkPicture: vi.fn() },
}));
vi.mock("../api/rpc", () => ({
  design: () => h.board,
  onBoardDrawn: (hear: (app: string) => void) => {
    h.hear.add(hear);
    return () => h.hear.delete(hear);
  },
}));

const EMBED = { id: "embed-1", docs: "docs-1", document: "Plan", by: "me", link: null };
const drawn = (app: string) => h.hear.forEach((f) => f(app));

beforeEach(() => {
  vi.useFakeTimers();
  h.board.listEmbeds.mockResolvedValue([EMBED]);
  h.board.listEmbedLinks.mockResolvedValue([]);
  h.board.makeEmbedLink.mockResolvedValue("ticket");
  h.board.updateLinkPicture.mockResolvedValue(null);
  h.board.sendEmbed.mockResolvedValue(null);
  h.board.stopEmbed.mockResolvedValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mount(canEdit: boolean, picture = vi.fn(() => "PNG")) {
  const hook = renderHook(() => useBoardEmbeds("board-1", canEdit, picture));
  await act(() => vi.advanceTimersByTimeAsync(0));
  return { ...hook, picture };
}

describe("useBoardEmbeds", () => {
  it("sends one new picture after a burst of this page's edits, and none for another board's", async () => {
    const { picture } = await mount(true);
    drawn("board-2");
    await vi.advanceTimersByTimeAsync(RESEND_MS);
    expect(picture).not.toHaveBeenCalled();
    drawn("board-1");
    await vi.advanceTimersByTimeAsync(RESEND_MS / 2);
    drawn("board-1");
    await vi.advanceTimersByTimeAsync(RESEND_MS);
    expect(h.board.sendEmbed).toHaveBeenCalledExactlyOnceWith({ docs: "docs-1", embed: "embed-1", document: "Plan", picture: "PNG" });
  });

  it("draws nothing once it is stopped, nor for someone who only views", async () => {
    const { result, picture } = await mount(true);
    await act(() => result.current.stop("embed-1"));
    expect(h.board.stopEmbed).toHaveBeenCalledWith({ embed: "embed-1" });
    drawn("board-1");
    await vi.advanceTimersByTimeAsync(RESEND_MS);
    expect(picture).not.toHaveBeenCalled();
    h.board.listEmbeds.mockClear();
    await mount(false);
    expect(h.board.listEmbeds).not.toHaveBeenCalled();
  });

  it("keeps the picture a copied link shows up to date, with no document showing the board yet", async () => {
    h.board.listEmbeds.mockResolvedValue([]);
    const { result } = await mount(true);
    drawn("board-1");
    await vi.advanceTimersByTimeAsync(RESEND_MS);
    expect(h.board.updateLinkPicture).not.toHaveBeenCalled();
    h.board.listEmbedLinks.mockResolvedValue([{ id: "l1", by: "me" }]);
    await act(async () => expect(await result.current.makeLink()).toBe("ticket"));
    expect(h.board.makeEmbedLink).toHaveBeenCalledWith({ picture: "PNG" });
    drawn("board-1");
    await vi.advanceTimersByTimeAsync(RESEND_MS);
    expect(h.board.updateLinkPicture).toHaveBeenCalledExactlyOnceWith({ picture: "PNG" });
  });
});
