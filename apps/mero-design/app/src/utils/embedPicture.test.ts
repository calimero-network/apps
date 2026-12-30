import { describe, expect, it, vi } from "vitest";
import { MAX_EMBED_BYTES, embedPicture } from "./embedPicture";

const png = (bytes: number) => `data:image/png;base64,${"A".repeat(Math.ceil((bytes * 4) / 3))}`;

describe("embedPicture", () => {
  it("draws the board smaller until a document takes it", () => {
    const render = vi.fn((side: number) => png(side > 1000 ? MAX_EMBED_BYTES * 2 : 1000));
    expect(embedPicture(render)).toHaveLength(1334);
    expect(render.mock.calls.map(([side]) => side)).toEqual([1600, 1200, 900]);
  });

  it("says so when no size fits", () => {
    expect(() => embedPicture(() => png(MAX_EMBED_BYTES + 3))).toThrow(/too detailed/);
  });
});
