import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NotFound } from "./InfoPages";
import { PricingPage } from "./PricingTiers";

afterEach(cleanup);

describe("the pricing page", () => {
  it("shows the tiers, the tax note, the comparison in groups and the questions, in calls only", () => {
    render(<PricingPage />);
    const page = screen.getByTestId("info-pricing");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Pay only for Cloud AI.");
    expect(screen.getByLabelText("$14 per 10 calls")).toBeTruthy();
    expect(screen.getByTestId("tax-note").textContent).toContain("Calimero Limited");
    const compare = screen.getByRole("region", { name: "Compare plans" });
    for (const g of ["Recording and transcripts", "Notes and insights", "Workspace", "Buying"]) {
      expect(within(compare).getByRole("heading", { name: g })).toBeTruthy();
    }
    expect(within(compare).getByRole("row", { name: /Renews/ }).textContent).toContain("Never");
    expect(screen.getByText("Do prices include tax?")).toBeTruthy();
    expect(page.textContent).not.toMatch(/credit|token|stripe|bitcoin/i);
  });
});

describe("the 404 page", () => {
  it("says the page doesn't exist and leads home", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { name: "This page doesn't exist" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Sylence" }).getAttribute("href")).toBe("#/");
  });
});
