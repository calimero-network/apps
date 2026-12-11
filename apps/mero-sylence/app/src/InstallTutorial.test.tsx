import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InstallPage } from "./InstallPage";
import { InstallTutorial } from "./InstallTutorial";
import { SCENE_MS, SPOT, cursorAt, scenes } from "./installTutorialScenes";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as Navigator & { brave?: unknown }).brave;
});

const caption = () => screen.getByTestId("tutorial-caption").textContent;
const selectedTab = () => screen.getByRole("tab", { selected: true }).textContent?.trim();

function reduceMotion() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduce"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

describe("install tutorial", () => {
  it("opens the tab for the browser it detects", () => {
    render(<InstallTutorial detected="chrome" />);
    expect(selectedTab()).toBe("Chrome");
    cleanup();
    render(<InstallTutorial detected="edge" />);
    expect(selectedTab()).toBe("Chrome");
    cleanup();
    Object.assign(navigator, { brave: {} });
    render(<InstallPage />);
    expect(selectedTab()).toBe("Brave");
    expect(screen.getByTestId("extensions-address").textContent).toBe("brave://extensions");
  });

  it("switches tabs by click and arrow key, with each browser's address", () => {
    render(<InstallTutorial detected="chrome" />);
    expect(screen.getByTestId("extensions-address").textContent).toBe("chrome://extensions");
    fireEvent.click(screen.getByRole("tab", { name: /Brave/ }));
    expect(selectedTab()).toBe("Brave");
    expect(screen.getByTestId("extensions-address").textContent).toBe("brave://extensions");
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
    expect(selectedTab()).toBe("Chrome");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /Chrome/ }));
  });

  it("captions each scene, and the CC button hides them", () => {
    render(<InstallTutorial detected="brave" />);
    const player = screen.getByTestId("tutorial-player");
    const list = scenes("brave");
    expect(list).toHaveLength(7);
    list.forEach((scene, i) => {
      expect(caption()).toBe(scene.caption);
      expect(screen.getByRole("slider", { name: "Seek" }).getAttribute("aria-valuetext")).toBe(
        `Step ${i + 1} of 7: ${scene.title}`,
      );
      fireEvent.keyDown(player, { key: "ArrowRight" });
    });
    expect(list[2]!.caption).toContain("brave://extensions");
    expect(scenes("chrome")[2]!.caption).toContain("chrome://extensions");
    fireEvent.keyDown(player, { key: "ArrowLeft" });
    expect(caption()).toBe(list[5]!.caption);

    const cc = screen.getByRole("button", { name: "Captions" });
    expect(cc.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(cc);
    expect(screen.queryByTestId("tutorial-caption")).toBeNull();
    expect(cc.getAttribute("aria-pressed")).toBe("false");
  });

  it("plays, pauses and steps on time", () => {
    vi.useFakeTimers();
    render(<InstallTutorial detected="chrome" />);
    const list = scenes("chrome");
    expect(screen.queryByTestId("tutorial-cursor")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Watch how to install · 0:39/ }));
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    act(() => vi.advanceTimersByTime(SCENE_MS + 300));
    expect(caption()).toBe(list[1]!.caption);
    expect(screen.getByTestId("tutorial-cursor")).toBeTruthy();

    // Space on the player pauses; time stands still.
    const player = screen.getByTestId("tutorial-player");
    fireEvent.keyDown(player, { key: " " });
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    act(() => vi.advanceTimersByTime(SCENE_MS * 2));
    expect(caption()).toBe(list[1]!.caption);

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => vi.advanceTimersByTime(SCENE_MS * list.length));
    expect(caption()).toBe(list[6]!.caption);
    expect(screen.getByRole("button", { name: /Watch again/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(caption()).toBe(list[0]!.caption);
  });

  it("moves the cursor to each click, and ripples on it", () => {
    const [download] = scenes("chrome");
    const click = download!.cursor.find((c) => c.click)!;
    expect(cursorAt(download!.cursor, click.t)).toEqual({ ...SPOT.download, clicking: true });
    expect(cursorAt(download!.cursor, 0)).toMatchObject({ x: 78, y: 88, clicking: false });
  });

  it("shows still frames with previous and next when motion is reduced", () => {
    reduceMotion();
    render(<InstallTutorial detected="chrome" />);
    const list = scenes("chrome");
    expect(screen.queryByRole("button", { name: /Watch how to install/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
    expect(screen.queryByTestId("tutorial-cursor")).toBeNull();
    expect(screen.getByText("Step 1 of 7")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Previous/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(screen.getByText("Step 2 of 7")).toBeTruthy();
    expect(caption()).toBe(list[1]!.caption);
    // Space does nothing; arrows still step.
    const player = screen.getByTestId("tutorial-player");
    fireEvent.keyDown(player, { key: " " });
    fireEvent.keyDown(player, { key: "ArrowRight" });
    expect(caption()).toBe(list[2]!.caption);
  });

  it("copies the extensions address", async () => {
    const write = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText: write } });
    render(<InstallTutorial detected="brave" />);
    fireEvent.click(screen.getByRole("button", { name: /Copy/ }));
    expect(write).toHaveBeenCalledWith("brave://extensions");
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(screen.getByTestId("tutorial-steps").textContent).toContain("Load unpacked");
  });
});
