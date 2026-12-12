import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LensLoader } from "./LensLoader";
import { LENS_FADE, LENS_PIECES, LENS_SLOT_S, drawLens, lensAlphas, lensParams, lensStage } from "./lib/lensLoaderDraw";

/** A 2D context that records the calls made on it. */
function fakeContext() {
  const calls: string[] = [];
  const target: Record<string, unknown> = { globalAlpha: 1 };
  const ctx = new Proxy(target, {
    get(t, key: string) {
      if (key in t) return t[key];
      return (..._args: unknown[]) => void calls.push(key);
    },
    set(t, key: string, value) {
      t[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const COLORS = { ink: "#111", accent: "#f50", line: "#ddd" };

describe("the review loader's pieces", () => {
  it("plays voice ring → waveform → tokens → scan, then loops", () => {
    expect(LENS_PIECES).toEqual(["voice-ring", "waveform", "tokens", "scan"]);
    const mid = (i: number) => (i + 0.5) * LENS_SLOT_S;
    expect([0, 1, 2, 3, 4].map((i) => lensStage(mid(i)).piece)).toEqual(["voice-ring", "waveform", "tokens", "scan", "voice-ring"]);
  });

  it("never shows two pieces at once, and fades each in and out", () => {
    for (let t = 0.013; t < LENS_SLOT_S * 8; t += 0.071) {
      expect(lensAlphas(t).filter((a) => a > 0)).toHaveLength(1);
    }
    expect(lensStage(0).alpha).toBe(0);
    expect(lensStage(LENS_SLOT_S * LENS_FADE * 0.5).alpha).toBeGreaterThan(0);
    expect(lensStage(LENS_SLOT_S * LENS_FADE * 0.5).alpha).toBeLessThan(1);
    expect(lensStage(LENS_SLOT_S * 0.5).alpha).toBe(1);
    expect(lensStage(LENS_SLOT_S * (1 - LENS_FADE * 0.5)).alpha).toBeLessThan(1);
  });

  it("takes its details from the seed", () => {
    const a = lensParams("folder-a");
    expect(lensParams("folder-a")).toEqual(a);
    expect(lensParams("folder-b")).not.toEqual(a);
    for (const seed of ["a", "b", "c", "folder-a", "folder-b", ""]) {
      const p = lensParams(seed);
      expect(p.bars).toBeGreaterThanOrEqual(24);
      expect(p.bars).toBeLessThanOrEqual(48);
      expect(p.sym).toBeGreaterThanOrEqual(5);
      expect(p.sym).toBeLessThanOrEqual(12);
    }
  });

  it("draws only the piece that is on", () => {
    const params = lensParams("x");
    const { ctx, calls } = fakeContext();
    expect(drawLens(ctx, 40, 40, LENS_SLOT_S * 3.5, params, COLORS)).toBe("scan");
    expect(calls).toContain("fillRect");
    expect(calls).not.toContain("arc");
  });
});

describe("LensLoader", () => {
  let fake: ReturnType<typeof fakeContext>;
  const raf = vi.fn(() => 7);
  const caf = vi.fn();

  beforeEach(() => {
    fake = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(fake.ctx as never);
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", caf);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    raf.mockClear();
    caf.mockClear();
  });

  it("is an image named for the review, and stops its frame on unmount", () => {
    const view = render(createElement(LensLoader, { seed: "folder-a" }));
    expect(screen.getByRole("img", { name: "Reviewing calls" })).toBeTruthy();
    expect(raf).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(caf).toHaveBeenCalledWith(7);
  });

  it("draws one still frame and starts no loop under reduced motion", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    render(createElement(LensLoader));
    expect(raf).not.toHaveBeenCalled();
    expect(fake.calls.filter((c) => c === "clearRect")).toHaveLength(1);
    expect(fake.calls).toContain("stroke");
  });

  it("pauses while the page is hidden", () => {
    render(createElement(LensLoader));
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(caf).toHaveBeenCalledWith(7);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(raf).toHaveBeenCalledTimes(2);
  });
});
