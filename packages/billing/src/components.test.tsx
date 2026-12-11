import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingNotice, BuyButton, Locked, PlanCard, PricingList, UpgradePrompt } from "./components";
import { account, pack, plan } from "./testing";

afterEach(cleanup);

const calls = { one: "call", other: "calls" };

describe("BuyButton", () => {
  it("buys once and shows the checkout opening", () => {
    const onBuy = vi.fn();
    const { rerender } = render(
      <BuyButton onBuy={onBuy} label="Buy 10 calls for $14">
        Buy
      </BuyButton>,
    );
    const button = screen.getByRole("button", { name: "Buy 10 calls for $14" });
    fireEvent.click(button);
    expect(onBuy).toHaveBeenCalledTimes(1);
    rerender(
      <BuyButton onBuy={onBuy} busy label="Buy 10 calls for $14">
        Buy
      </BuyButton>,
    );
    expect(button?.getAttribute("aria-busy")).toBe("true");
    expect(button.textContent).toContain("Opening checkout");
    fireEvent.click(button);
    expect(onBuy).toHaveBeenCalledTimes(1);
  });

  it("can be disabled", () => {
    const onBuy = vi.fn();
    render(
      <BuyButton onBuy={onBuy} disabled>
        Buy
      </BuyButton>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Buy" }));
    expect(onBuy).not.toHaveBeenCalled();
  });
});

describe("PlanCard", () => {
  it("shows a skeleton while the account is read", () => {
    render(<PlanCard account={null} balance="calls" units={calls} />);
    expect(screen.getByLabelText("Plan and balance")?.getAttribute("aria-busy")).toBe("true");
  });

  it("shows the units left and whose they are", () => {
    render(<PlanCard account={account({ balances: { calls: 7 } })} balance="calls" units={calls} fallbackTitle="Cloud AI calls" />);
    expect(screen.getByRole("heading", { name: "Cloud AI calls" })).toBeTruthy();
    expect(screen.getByTestId("cb-balance").textContent).toBe("7 calls left");
    expect(screen.getByText(/belong to this workspace/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Manage/ })).toBeNull();
  });

  it("counts one unit in the singular, and only what is left: nothing free to start", () => {
    const { rerender } = render(<PlanCard account={account({ balances: { calls: 1 } })} balance="calls" units={calls} />);
    expect(screen.getByTestId("cb-balance").textContent).toBe("1 call left");
    rerender(<PlanCard account={account()} balance="calls" units={calls} />);
    expect(screen.getByTestId("cb-balance").textContent).toBe("0 calls left");
    expect(screen.queryByText(/free/i)).toBeNull();
  });

  it("shows no units left", () => {
    render(<PlanCard account={account({ balances: { calls: "0" } })} balance="calls" units={calls} />);
    expect(screen.getByTestId("cb-balance").textContent).toBe("0 calls left");
  });

  it("shows an active plan with its renewal and Manage billing", () => {
    const onManage = vi.fn();
    render(
      <PlanCard
        account={account({ hasCustomer: true, entitlements: [{ name: "pro", status: "active", until: "1767225600000" }] })}
        balance="calls"
        units={calls}
        planNames={{ pro: "Pro" }}
        onManage={onManage}
        locale="en-US"
      />,
    );
    expect(screen.getByRole("heading", { name: "Pro" })).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText(/Renews Jan 1, 2026/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Manage billing" }));
    expect(onManage).toHaveBeenCalled();
  });

  it("asks to update the payment of a plan past due", () => {
    const onManage = vi.fn();
    render(
      <PlanCard
        account={account({ hasCustomer: true, entitlements: [{ name: "pro", status: "past_due", until: "1767225600000" }] })}
        balance="calls"
        units={calls}
        onManage={onManage}
      />,
    );
    expect(screen.getByText("Payment due")).toBeTruthy();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/last payment didn't go through/);
    fireEvent.click(within(alert).getByRole("button", { name: "Update payment" }));
    expect(onManage).toHaveBeenCalled();
  });

  it("asks someone who may not manage billing to ask an admin, in place of the button", () => {
    const onManage = vi.fn();
    render(
      <PlanCard
        account={account({ hasCustomer: true, entitlements: [{ name: "pro", status: "past_due", until: "1767225600000" }] })}
        balance="calls"
        units={calls}
        onManage={onManage}
        canManage={false}
      />,
    );
    expect(screen.queryByRole("button", { name: "Manage billing" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Update payment" })).toBeNull();
    expect(screen.getByTestId("cb-ask-admin").textContent).toBe("Ask an admin to manage billing.");
  });

  it("asks nothing before the workspace bought anything", () => {
    render(<PlanCard account={account()} balance="calls" units={calls} canManage={false} />);
    expect(screen.queryByTestId("cb-ask-admin")).toBeNull();
  });

  it("says when a plan ended", () => {
    render(<PlanCard account={account({ entitlements: [{ name: "pro", status: "canceled", until: "1" }] })} balance="calls" units={calls} />);
    expect(screen.getByText("Ended")).toBeTruthy();
    expect(screen.getByText(/plan has ended/)).toBeTruthy();
  });

  it("names the plan, owner and buttons in the app's words", () => {
    render(
      <PlanCard
        account={account({ hasCustomer: true, balances: { calls: 3 } })}
        balance="calls"
        units={calls}
        owner="Acme"
        onManage={vi.fn()}
        labels={{ noPlanTitle: "Credits", manage: "Billing settings", left: "remaining" }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Credits" })).toBeTruthy();
    expect(screen.getByTestId("cb-balance").textContent).toBe("3 calls remaining");
    expect(screen.getByText(/belong to Acme/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Billing settings" })).toBeTruthy();
  });

  it("shows the opening portal", () => {
    render(<PlanCard account={account({ hasCustomer: true })} balance="calls" units={calls} onManage={vi.fn()} managing />);
    expect(screen.getByRole("button", { name: "Opening…" })?.getAttribute("aria-busy")).toBe("true");
  });
});

describe("PricingList", () => {
  const catalog = [pack("price_10", 10, 1400), pack("price_50", 50, 5000, { productName: "50 calls", description: "For busy teams" }), plan("price_pro", 2900)];

  it("lists packs paid once, then plans that renew, priced with Intl", () => {
    const onBuy = vi.fn();
    render(<PricingList catalog={catalog} onBuy={onBuy} units={calls} locale="en-US" />);
    const packs = screen.getByRole("region", { name: "One-time" });
    const plans = screen.getByRole("region", { name: "Plans" });
    expect(within(packs).getAllByRole("listitem")).toHaveLength(2);
    expect(within(packs).getByText("$14")).toBeTruthy();
    expect(within(packs).getByText(/\$1\.40 per call/)).toBeTruthy();
    expect(within(packs).getAllByText(/Paid once/)).toHaveLength(2);
    expect(within(packs).getByText("For busy teams")).toBeTruthy();
    expect(within(plans).getByText("$29")).toBeTruthy();
    expect(within(plans).getByText("/ month")).toBeTruthy();
    expect(within(plans).getByText(/100 calls every month/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Buy 10 calls for $14" }));
    expect(onBuy).toHaveBeenCalledWith("price_10");
    fireEvent.click(screen.getByRole("button", { name: "Buy Pro for $29 / month" }));
    expect(onBuy).toHaveBeenCalledWith("price_pro");
  });

  it("features the first pack", () => {
    render(<PricingList catalog={catalog} onBuy={vi.fn()} units={calls} />);
    const [first, second] = screen.getAllByRole("listitem");
    expect(first?.className).toContain("cb-price--featured");
    expect(second?.className).not.toContain("cb-price--featured");
  });

  it("shows one checkout opening and holds the others", () => {
    render(<PricingList catalog={catalog} onBuy={vi.fn()} busy="price_50" units={calls} />);
    expect(screen.getAllByRole("button").filter((b) => b.getAttribute("aria-busy") === "true")).toHaveLength(1);
    expect((screen.getByRole("button", { name: /Buy 10 calls/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows prices without buttons to someone who may not buy", () => {
    render(<PricingList catalog={catalog} onBuy={vi.fn()} canBuy={false} units={calls} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByText("$14")).toBeTruthy();
  });

  it("takes an app's own words over the neutral defaults", () => {
    render(<PricingList catalog={catalog} onBuy={vi.fn()} units={calls} locale="en-US" labels={{ oneTime: "Packs", buy: "Get", subscribe: "Join" }} />);
    expect(screen.getByRole("region", { name: "Packs" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Plans" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Get 10 calls for $14" }).textContent).toContain("Get");
    expect(screen.getByRole("button", { name: "Get Pro for $29 / month" }).textContent).toContain("Join");
  });

  it("says when nothing is for sale", () => {
    render(<PricingList catalog={[]} onBuy={vi.fn()} />);
    expect(screen.getByText("Nothing is for sale yet.")).toBeTruthy();
  });

  it("shows a price the payment service computes as a dash", () => {
    render(<PricingList catalog={[pack("price_x", 10, 0, { unitAmount: null })]} onBuy={vi.fn()} units={calls} />);
    expect(screen.getByText("—")).toBeTruthy();
  });
});

describe("Locked and UpgradePrompt", () => {
  it("shows the feature as it is when unlocked", () => {
    render(
      <Locked locked={false} title="Out of calls">
        <button type="button">Analyze</button>
      </Locked>,
    );
    expect(screen.getByRole("button", { name: "Analyze" })).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("puts a locked feature out of reach under a prompt with why and the way to buy", () => {
    const { container } = render(
      <Locked locked title="Out of Cloud AI calls" reason="Buy calls to analyze with Cloud AI." action={<a href="#/billing">Buy calls</a>}>
        <button type="button">Analyze</button>
      </Locked>,
    );
    expect(screen.queryByRole("button", { name: "Analyze" })).toBeNull();
    const note = screen.getByRole("note", { name: "Out of Cloud AI calls" });
    expect(note.textContent).toContain("Buy calls to analyze with Cloud AI.");
    expect(within(note).getByRole("link", { name: "Buy calls" })?.getAttribute("href")).toBe("#/billing");
    const preview = container.querySelector(".cb-locked-preview");
    expect(preview?.getAttribute("aria-hidden")).toBe("true");
    expect(preview?.hasAttribute("inert")).toBe(true);
  });

  it("prompts on its own, compact or not", () => {
    const { rerender, container } = render(<UpgradePrompt title="A Pro feature">Upgrade to use it.</UpgradePrompt>);
    expect(screen.getByRole("note", { name: "A Pro feature" }).textContent).toContain("Upgrade to use it.");
    rerender(<UpgradePrompt title="A Pro feature" compact />);
    expect(container.querySelector(".cb-upgrade--compact")).toBeTruthy();
  });
});

describe("BillingNotice", () => {
  it("announces an error and shows information quietly", () => {
    const { rerender } = render(<BillingNotice error={{ message: "The payment service couldn't finish this." }} />);
    expect(screen.getByRole("alert").textContent).toContain("couldn't finish");
    rerender(<BillingNotice tone="info" error={{ message: "Your payment is on its way." }} />);
    expect(screen.getByRole("status").textContent).toContain("on its way");
  });
});
