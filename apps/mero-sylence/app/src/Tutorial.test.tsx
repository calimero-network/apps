import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Tutorial, tutorialSeen } from "./Tutorial";
import { CLOUD_AI_READY } from "./lib/analyzeWith";
import { FEATURES, planLabel } from "./lib/features";

const N = 15;
const CLOUD = planLabel("cloud", CLOUD_AI_READY);

/** The overview's buttons, one per step. */
function openOverview() {
  fireEvent.click(screen.getByRole("button", { name: "All steps" }));
  return within(screen.getByRole("list", { name: "All steps" })).getAllByRole("button");
}

describe("Tutorial", () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it("steps forward and back, jumps by dot, and is seen once closed", () => {
    const onClose = vi.fn();
    expect(tutorialSeen()).toBe(false);
    render(<Tutorial open onClose={onClose} />);
    expect(screen.getByText(`Step 1 of ${N}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Back/ })).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(screen.getByRole("heading", { name: "Sign in and pick a workspace" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(screen.getByText(`Step 1 of ${N}`)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(`Step ${N}:`) }));
    expect(screen.getByRole("heading", { name: "Your plan and calls" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    expect(onClose).toHaveBeenCalled();
    expect(tutorialSeen()).toBe(true);
  });

  it("follows the arrow keys", () => {
    render(<Tutorial open onClose={() => {}} />);
    fireEvent.keyDown(screen.getByTestId("tutorial"), { key: "ArrowRight" });
    expect(screen.getByText(`Step 2 of ${N}`)).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("tutorial"), { key: "ArrowLeft" });
    expect(screen.getByText(`Step 1 of ${N}`)).toBeTruthy();
  });

  it("covers every feature", () => {
    render(<Tutorial open onClose={() => {}} />);
    const names = openOverview().map((b) => b.getAttribute("aria-label"));
    expect(names).toHaveLength(N);
    for (const title of [
      "Or upload a recording",
      "Summary and action items",
      "Open action items, assigned",
      "Search every meeting",
      "Share an excerpt",
      "People insights",
      "Collections and interview reviews",
      "On your computer or with Cloud AI",
      "Your plan and calls",
    ]) {
      expect(names.some((n) => n?.includes(`: ${title},`))).toBe(true);
    }
  });
});

describe("the tutorial's plan pills", () => {
  afterEach(cleanup);

  it("say Free, Free · Cloud AI, or Cloud AI only with calls or Coming soon", () => {
    expect(planLabel("free", true)).toBe("Free");
    expect(planLabel("both", false)).toBe("Free · Cloud AI");
    expect(planLabel("cloud", true)).toBe("Cloud AI only · uses calls");
    expect(planLabel("cloud", false)).toBe("Cloud AI only · Coming soon");
  });

  it("show on each step, with the plan the pricing page gives the feature", () => {
    render(<Tutorial open onClose={() => {}} />);
    expect(screen.getByTestId("tutorial-tier").textContent).toBe("Free · Cloud AI");
    const items = openOverview();
    const labelOf = (title: string) => items.find((b) => b.getAttribute("aria-label")?.includes(`: ${title},`))?.getAttribute("aria-label");
    expect(labelOf("Or upload a recording")).toMatch(new RegExp(`, ${planLabel(FEATURES.upload.plan, CLOUD_AI_READY)}$`));
    expect(labelOf("Your plan and calls")).toMatch(new RegExp(`, ${CLOUD}$`));
  });

  it("tag collections and interview reviews as Cloud AI only, never free", () => {
    expect(FEATURES.interviewReview.plan).toBe("cloud");
    expect(FEATURES.collections.plan).toBe("cloud");
    render(<Tutorial open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: /Collections and interview reviews/ }));
    expect(screen.getByTestId("tutorial-tier").textContent).toBe(CLOUD);
    expect(screen.getByTestId("tutorial-tier").textContent).not.toMatch(/^Free/);
  });

  it.skipIf(CLOUD_AI_READY)("show Coming soon on Cloud AI steps while Cloud AI is off", () => {
    render(<Tutorial open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: /Collections and interview reviews/ }));
    expect(screen.getByTestId("tutorial-tier").textContent).toBe("Cloud AI only · Coming soon");
    expect(screen.queryByText(/uses calls/)).toBeNull();
    openOverview();
    expect(screen.queryByText(/uses calls/)).toBeNull();
    expect(screen.getAllByText(/Coming soon/).length).toBeGreaterThanOrEqual(2);
  });
});

describe("the tutorial's overview", () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it("lists every step with its pill and jumps to the one picked", () => {
    render(<Tutorial open onClose={() => {}} />);
    const toggle = screen.getByRole("button", { name: "All steps" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const items = openOverview();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(items).toHaveLength(N);
    expect(within(screen.getByRole("list", { name: "All steps" })).getAllByTestId("tutorial-tier")).toHaveLength(N);
    expect(document.activeElement).toBe(items[0]);
    expect(items[0]!.getAttribute("aria-current")).toBe("step");

    fireEvent.click(items.find((b) => b.getAttribute("aria-label")?.startsWith("Step 9: Search every meeting"))!);
    expect(screen.queryByRole("list", { name: "All steps" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Search every meeting" })).toBeTruthy();
    expect(screen.getByText(`Step 9 of ${N}`)).toBeTruthy();
    expect(document.activeElement).toBe(toggle);
  });

  it("moves with the arrow keys and leaves on Escape without closing the tutorial", () => {
    const onClose = vi.fn();
    render(<Tutorial open onClose={onClose} />);
    const dialog = screen.getByTestId("tutorial");
    const items = openOverview();

    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(dialog, { key: "End" });
    expect(document.activeElement).toBe(items[N - 1]);
    fireEvent.keyDown(dialog, { key: "Home" });
    expect(document.activeElement).toBe(items[0]);
    // Arrows move in the overview, not between steps.
    expect(screen.queryByText(/Step \d+ of/)).toBeNull();

    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("list", { name: "All steps" })).toBeNull();
    expect(screen.getByText(`Step 1 of ${N}`)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
