import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Popover } from "./Popover";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A button at `left` px from the screen's left edge. */
function anchorAt(left: number): HTMLElement {
  const el = document.createElement("button");
  el.getBoundingClientRect = () => ({ left, right: left + 40, top: 60, bottom: 100, width: 40, height: 40, x: left, y: 60, toJSON: () => ({}) });
  document.body.append(el);
  return el;
}

function placed(): { left: number; width: number } {
  const el = screen.getByRole("dialog");
  return { left: parseFloat(el.style.left), width: parseFloat(el.style.width) };
}

describe("Popover on a phone", () => {
  it("stays inside a 375px screen when opened near its right edge", () => {
    vi.stubGlobal("innerWidth", 375);
    vi.stubGlobal("innerHeight", 700);
    render(
      <Popover anchor={anchorAt(330)} width={260}>
        menu
      </Popover>,
    );
    const { left, width } = placed();
    expect(width).toBe(260);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + width).toBeLessThanOrEqual(375 - 8);
  });

  it("narrows to the screen less 8px a side when it is wider than the screen", () => {
    vi.stubGlobal("innerWidth", 240);
    vi.stubGlobal("innerHeight", 700);
    render(
      <Popover anchor={anchorAt(100)} width={260}>
        menu
      </Popover>,
    );
    expect(placed()).toEqual({ left: 8, width: 224 });
  });
});
