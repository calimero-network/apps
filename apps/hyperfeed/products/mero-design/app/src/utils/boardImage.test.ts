import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ shrinkImage: vi.fn() }));
vi.mock("@calimero-apps/image-shrink", () => h);

import { boardImageBytes, getKeepOriginal, setKeepOriginal } from "./boardImage";

const file = new File([new Uint8Array(10)], "a.png", { type: "image/png" });
const shrunk = new Blob([new Uint8Array(2)]);

beforeEach(() => {
  localStorage.clear();
  h.shrinkImage.mockReset().mockResolvedValue(shrunk);
});

describe("boardImageBytes", () => {
  it("shrinks to the board's display size by default", async () => {
    expect(await boardImageBytes(file)).toBe(shrunk);
    expect(h.shrinkImage).toHaveBeenCalledWith(file, { maxSide: 1600 });
  });

  it("sends the original once the person keeps originals", async () => {
    setKeepOriginal(true);
    expect(await boardImageBytes(file)).toBe(file);
    expect(h.shrinkImage).not.toHaveBeenCalled();
  });
});

describe("keep original preference", () => {
  it("is off until set, remembered, and can be turned off again", () => {
    expect(getKeepOriginal()).toBe(false);
    setKeepOriginal(true);
    expect(getKeepOriginal()).toBe(true);
    setKeepOriginal(false);
    expect(getKeepOriginal()).toBe(false);
  });

  it("survives storage that throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(getKeepOriginal()).toBe(false);
    expect(() => setKeepOriginal(true)).not.toThrow();
    vi.restoreAllMocks();
  });
});
