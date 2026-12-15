import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NotFound } from "./InfoPages";
import { PricingPage } from "./PricingTiers";
import { CLOUD_AI_READY } from "./lib/analyzeWith";
import { FEATURES, type Plan } from "./lib/features";

afterEach(cleanup);

describe("the pricing page", () => {
  it("shows the tiers, the tax note, the comparison in groups and the questions, in calls only", () => {
    render(<PricingPage />);
    const page = screen.getByTestId("info-pricing");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(CLOUD_AI_READY ? "Pay only for Cloud AI." : "Cloud AI is coming soon.");
    expect(screen.getByLabelText("$14 per 10 calls")).toBeTruthy();
    expect(screen.getByTestId("tax-note").textContent).toContain("Calimero Trading Limited");
    const compare = screen.getByRole("region", { name: "Compare plans" });
    for (const g of ["Recording and transcripts", "Notes and insights", "Workspace", "Buying"]) {
      expect(within(compare).getByRole("heading", { name: g })).toBeTruthy();
    }
    expect(within(compare).getByRole("row", { name: /Renews/ }).textContent).toContain("Never");
    expect(screen.getByText("Do prices include tax?")).toBeTruthy();
    expect(page.textContent).not.toMatch(/credit|token|stripe|bitcoin/i);
  });
});

describe("interview reviews on the pricing page", () => {
  it("are Cloud AI only: not in Free, not run on this computer", () => {
    render(<PricingPage />);
    expect(screen.getByTestId("tier-free").textContent).not.toMatch(/interview review/i);
    const compare = screen.getByRole("region", { name: "Compare plans" });
    const row = within(compare).getByRole("row", { name: /Interview reviews of a collection/ });
    expect(row.textContent).toContain("Cloud AI");
    expect(row.textContent).not.toMatch(/your computer/i);
    expect(within(row).getByLabelText("Not included")).toBeTruthy();
  });
});

describe.skipIf(CLOUD_AI_READY)("the pricing page while Cloud AI is coming soon", () => {
  it("marks Cloud AI as coming soon and offers nothing to buy", () => {
    render(<PricingPage />);
    const cloud = within(screen.getByTestId("tier-cloud"));
    expect(cloud.getByText("Coming soon", { selector: ".soon-tag" })).toBeTruthy();
    expect(cloud.getByRole("button", { name: "Coming soon" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("link", { name: /^Get / })).toBeNull();
    expect(screen.queryByRole("button", { name: /Buy/ })).toBeNull();
    const compare = screen.getByRole("region", { name: "Compare plans" });
    expect(compare.textContent).toContain("Coming soon");
  });
});

describe("the 404 page", () => {
  it("says the page doesn't exist and leads home", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { name: "This page doesn't exist" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Sylence" }).getAttribute("href")).toBe("#/");
  });
});

describe("the comparison's shared features", () => {
  it("lists each one, ticked only on the plans that have it", () => {
    render(<PricingPage />);
    const compare = screen.getByRole("region", { name: "Compare plans" });
    for (const f of Object.values(FEATURES) as { name: string; plan: Plan }[]) {
      const row = within(compare).getByRole("row", { name: new RegExp(`^${f.name}`) });
      const [free, cloud] = within(row).getAllByRole("cell");
      expect(free!.querySelector("[aria-label='Not included']") !== null).toBe(f.plan === "cloud");
      expect(cloud!.querySelector("[aria-label='Not included']") !== null).toBe(f.plan === "free");
    }
    expect(screen.getByTestId("tier-free").textContent).not.toMatch(/collection|interview review/i);
  });
});
