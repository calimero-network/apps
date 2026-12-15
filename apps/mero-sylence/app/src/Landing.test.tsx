import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Landing } from "./Landing";
import { CLOUD_AI_READY } from "./lib/analyzeWith";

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
  it("shows Free and Cloud AI near the end: $14 for 10 calls, the tax note, explainers and a nav link", () => {
    const onSignIn = vi.fn();
    render(<Landing onSignIn={onSignIn} onInstall={() => {}} />);
    const section = document.getElementById("pricing")!;
    expect(section).toBeTruthy();
    // After every other section but the last.
    expect(section.nextElementSibling?.id).toBe("get");
    const plans = within(section);
    expect(plans.getByRole("heading", { name: "Want to try it out?" })).toBeTruthy();
    expect(plans.getByLabelText("$0 forever")).toBeTruthy();
    expect(plans.getByLabelText("$14 per 10 calls")).toBeTruthy();
    if (CLOUD_AI_READY) {
      expect(plans.getByTestId("tier-cloud").textContent).toContain("Popular");
    } else {
      // Cloud AI is coming soon: nothing to buy yet.
      const cloud = within(plans.getByTestId("tier-cloud"));
      expect(cloud.queryByText("Popular")).toBeNull();
      expect(cloud.getByText("Coming soon", { selector: ".soon-tag" })).toBeTruthy();
      expect(cloud.getByRole("button", { name: "Coming soon" }).hasAttribute("disabled")).toBe(true);
      expect(cloud.queryByRole("link")).toBeNull();
      expect(section.textContent).toContain("Cloud AI, with nothing to download, is coming soon.");
    }
    expect(plans.getByTestId("tier-cloud").textContent).toContain("Paid once, never renews");
    expect(plans.getByTestId("tier-free").textContent).toContain("Unlimited calls");
    expect(plans.getByTestId("tax-note").textContent).toContain("Calimero Trading Limited, a company registered in the United Kingdom");
    expect(plans.getByRole("heading", { name: /^Pay per call, nothing renews/ })).toBeTruthy();
    expect(section.textContent).not.toMatch(/credit|token|stripe|bitcoin/i);
    expect(plans.getByRole("link", { name: "Refund policy" }).getAttribute("href")).toBe("#/refunds");
    expect(plans.getByRole("link", { name: "Compare plans" }).getAttribute("href")).toBe("#/pricing");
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
