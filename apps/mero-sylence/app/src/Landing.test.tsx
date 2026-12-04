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
  it("is not shown while Cloud AI credits are off", () => {
    render(<Landing onSignIn={() => {}} onInstall={() => {}} />);
    expect(document.getElementById("pricing")).toBeNull();
    expect(screen.queryByRole("link", { name: "Pricing" })).toBeNull();
  });

  it("shows Free and Cloud AI credits, the packs, the questions and a nav link", () => {
    const onSignIn = vi.fn();
    render(<Landing onSignIn={onSignIn} onInstall={() => {}} pricing />);
    const section = document.getElementById("pricing")!;
    expect(section).toBeTruthy();
    const plans = within(section);
    expect(plans.getByRole("heading", { name: /Free on your laptop/ })).toBeTruthy();
    expect(section.textContent).toContain("$0");
    expect(section.textContent).toContain("Unlimited meetings");
    expect(section.textContent).toContain("Cloud AI credits");
    expect(section.textContent).toContain("about 125 one-hour meetings");
    expect(section.textContent).toContain("no subscription");
    expect(section.textContent).toContain("Credits never expire");
    for (const price of ["$10", "$25", "$50"]) expect(plans.getAllByText(price).length).toBeGreaterThan(0);
    expect(plans.getByText("Do credits expire?")).toBeTruthy();
    expect(plans.getByText("What happens when I run out?")).toBeTruthy();
    expect(section.textContent).toContain("5 credits for a meeting up to 30 minutes, 8 up to an hour, 10 for anything longer");
    fireEvent.click(plans.getByRole("button", { name: "Create an account" }));
    expect(onSignIn).toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Pricing" }).getAttribute("href")).toBe("#pricing");
  });
});
