import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Landing } from "./Landing";

afterEach(cleanup);

describe("the front door", () => {
  it("offers to create an account, and to sign in, both opening the passkey panel", () => {
    const onSignIn = vi.fn();
    render(<Landing onSignIn={onSignIn} onInstall={() => {}} />);
    const create = screen.getAllByRole("button", { name: "Create an account" });
    expect(create.length).toBeGreaterThan(0);
    fireEvent.click(create[0]!);
    fireEvent.click(screen.getAllByRole("button", { name: "Sign in" })[0]!);
    expect(onSignIn).toHaveBeenCalledTimes(2);
  });
});

describe("pricing", () => {
  it("shows Free and Cloud AI near the end: $14 for 10 calls, no subscription, no refunds, and a nav link", () => {
    const onSignIn = vi.fn();
    render(<Landing onSignIn={onSignIn} onInstall={() => {}} />);
    const section = document.getElementById("pricing")!;
    expect(section).toBeTruthy();
    // After every other section but the last.
    expect(section.nextElementSibling?.id).toBe("get");
    const plans = within(section);
    expect(plans.getByRole("heading", { name: "Want to try it out?" })).toBeTruthy();
    expect(section.textContent).toContain("$0");
    expect(section.textContent).toContain("Unlimited calls");
    expect(section.textContent).toContain("$14");
    expect(section.textContent).toContain("per 10 calls");
    expect(section.textContent).toContain("Any laptop or desktop");
    expect(plans.getByText("Is it a subscription?")).toBeTruthy();
    expect(plans.getByText("Can I get a refund?")).toBeTruthy();
    expect(section.textContent).not.toMatch(/credit|token/i);
    // Tier cards, then how payments are taken.
    expect(plans.getByTestId("tier-cloud").textContent).toContain("Recommended");
    expect(plans.getByTestId("payments").textContent).toContain("Stripe");
    for (const m of ["Visa", "Mastercard", "USDC", "Bitcoin", "Ethereum", "Coming soon"]) expect(plans.getByTestId("payments").textContent).toContain(m);
    expect(plans.getByRole("link", { name: "Refund policy" }).getAttribute("href")).toBe("#/refunds");
    fireEvent.click(plans.getByRole("button", { name: "Start free" }));
    expect(onSignIn).toHaveBeenCalled();
    expect(screen.getAllByRole("link", { name: "Pricing" })[0]!.getAttribute("href")).toBe("#pricing");
  });

  it("folds the links into a menu on small screens", () => {
    render(<Landing onSignIn={() => {}} onInstall={() => {}} />);
    const button = screen.getByRole("button", { name: "Open menu" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    const menu = screen.getByRole("navigation", { name: "menu" });
    expect(within(menu).getByRole("link", { name: "Pricing" })).toBeTruthy();
    fireEvent.click(within(menu).getByRole("link", { name: "Pricing" }));
    expect(screen.queryByRole("navigation", { name: "menu" })).toBeNull();
  });
});
