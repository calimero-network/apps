import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfirmationsForTests } from "@calimero-apps/billing";
import { BillingPage } from "./BillingPage";
import { BILLING_ENABLED, mockBilling, type BillingClient, type MockLedger } from "./lib/billing";
import { parseRoute, routeHash } from "./route";

const PAGE = "http://localhost:3000/#/billing";

beforeEach(() => {
  window.history.replaceState(null, "", PAGE);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetConfirmationsForTests();
  vi.restoreAllMocks();
});

const ledger = (start: Partial<MockLedger>) => mockBilling(localStorage, { start });

function show(client: BillingClient | null, name: string | null = "Launch team") {
  return render(<BillingPage workspaceName={name} client={client} onBack={() => undefined} />);
}

describe("the Billing page", () => {
  it("shows a skeleton while it reads", async () => {
    const client = ledger({ calls: 3 });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const status = client.api.status;
    vi.spyOn(client.api, "status").mockImplementation(async () => {
      await gate;
      return status();
    });
    show(client);
    expect(screen.getByLabelText("Loading billing")).toBeTruthy();
    expect(screen.getByLabelText("Plan and balance").getAttribute("aria-busy")).toBe("true");
    await act(async () => release());
    await screen.findByTestId("cb-balance");
  });

  it("with no calls left: 0 calls, the packs and plans for sale, and calls belong to the workspace", async () => {
    show(ledger({ calls: 0 }));
    expect((await screen.findByTestId("cb-balance")).textContent).toBe("0 Cloud AI calls left");
    expect(screen.getByText(/belong to Launch team, shared by everyone in it/)).toBeTruthy();
    expect(screen.getByText("Cloud AI calls for Launch team, shared by everyone in it.")).toBeTruthy();
    const packs = screen.getByRole("region", { name: "Packs" });
    expect(within(packs).getByText("$14")).toBeTruthy();
    expect(within(packs).getByText("$59")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Plans" })).getByText("$99")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Manage billing" })).toBeNull();
    expect(screen.getByText("Local models stay free")).toBeTruthy();
    expect(screen.getByRole("note").textContent).toContain("Preview");
  });

  it("starts with no free calls, and says what uses one", async () => {
    show(ledger({}));
    expect((await screen.findByTestId("cb-balance")).textContent).toBe("0 Cloud AI calls left");
    expect(screen.queryByText(/free to start/)).toBeNull();
    expect(screen.queryByTestId("billing-trial-to-come")).toBeNull();
    expect(
      screen.getByText("Local models are free. Cloud AI uses one call per meeting, review or comparison. Re-running on the same content is free."),
    ).toBeTruthy();
  });

  it("with a plan active, and Manage billing", async () => {
    show(ledger({ calls: 100, hasCustomer: true, entitlements: [{ name: "team", status: "active", until: "1798761600000" }] }));
    expect(await screen.findByRole("heading", { name: "Team" })).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText(/Renews/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Manage billing" })).toBeTruthy();
    expect(screen.queryByTestId("cb-ask-admin")).toBeNull();
  });

  it("a member sees the calls and buys, and is asked to ask an admin in place of Manage billing", async () => {
    show(ledger({ calls: 4, hasCustomer: true, owner: false, canBuy: true, canManage: false }));
    expect((await screen.findByTestId("cb-balance")).textContent).toBe("4 Cloud AI calls left");
    expect(screen.queryByRole("button", { name: "Manage billing" })).toBeNull();
    expect(screen.getByTestId("cb-ask-admin").textContent).toBe("Ask an admin to manage billing.");
    expect(screen.getByRole("button", { name: "Buy 10 Cloud AI calls for $14" })).toBeTruthy();
  });

  it("an admin who is not the owner manages billing", async () => {
    const client = ledger({ calls: 4, hasCustomer: true, owner: false, canManage: true });
    const portal = vi.spyOn(client.api, "portal");
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, href: PAGE, assign } as Location);
    show(client);
    fireEvent.click(await screen.findByRole("button", { name: "Manage billing" }));
    await waitFor(() => expect(portal).toHaveBeenCalled());
  });

  it("with a plan past due: asks to update the payment", async () => {
    show(ledger({ calls: 0, hasCustomer: true, entitlements: [{ name: "team", status: "past_due", until: "1798761600000" }] }));
    expect(await screen.findByText("Payment due")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("last payment didn't go through");
    expect(screen.getByRole("button", { name: "Update payment" })).toBeTruthy();
  });

  it("buys a pack: leaves for the checkout with a return to this page", async () => {
    const client = ledger({ calls: 0 });
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, href: PAGE, assign } as Location);
    const checkout = vi.spyOn(client.api, "checkout");
    show(client);
    fireEvent.click(await screen.findByRole("button", { name: "Buy 10 Cloud AI calls for $14" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(checkout).toHaveBeenCalledWith("price_mock_10", "http://localhost:3000/?billing_return=1#/billing");
    expect(String(assign.mock.calls[0]![0])).toMatch(/billing_session=cs_mock_/);
  });

  it("back from a paid checkout: confirms once, adds the calls, cleans the address", async () => {
    const client = ledger({ calls: 0 });
    const { sessionId } = await client.api.checkout("price_mock_10", "http://localhost:3000/?billing_return=1#/billing");
    window.history.replaceState(null, "", `/?billing_return=1&billing_session=${sessionId}#/billing`);
    const confirm = vi.spyOn(client.api, "confirm");
    show(client);
    const banner = await screen.findByTestId("billing-return");
    await waitFor(() => expect(banner.textContent).toContain("Payment received"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("#/billing");
    await waitFor(() => expect(screen.getByTestId("cb-balance").textContent).toBe("10 Cloud AI calls left"));
    fireEvent.click(within(banner).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("billing-return")).toBeNull();
  });

  it("back from a cancelled checkout: says nothing was charged", async () => {
    window.history.replaceState(null, "", "/?billing_return=1#/billing");
    show(ledger({ calls: 0 }));
    expect((await screen.findByTestId("billing-return")).textContent).toContain("Checkout cancelled");
    expect(screen.getByTestId("billing-return").textContent).toContain("Nothing was charged");
  });

  it("back from a payment not cleared yet: says so and checks again", async () => {
    const client = ledger({ calls: 0 });
    window.history.replaceState(null, "", "/?billing_return=1&billing_session=cs_unknown#/billing");
    const refresh = vi.spyOn(client.api, "refresh");
    show(client);
    const banner = await screen.findByTestId("billing-return");
    await waitFor(() => expect(banner.textContent).toContain("Payment processing"));
    fireEvent.click(within(banner).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("says why a return could not be confirmed", async () => {
    const client = ledger({ calls: 0 });
    vi.spyOn(client.api, "confirm").mockRejectedValue(Object.assign(new Error("x"), { appCode: "Billing", fields: { code: "NotThisInstance" } }));
    window.history.replaceState(null, "", "/?billing_return=1&billing_session=cs_x#/billing");
    show(client);
    await waitFor(() => expect(screen.getByTestId("billing-return").textContent).toContain("belongs to another workspace"));
  });

  it("says why a checkout was refused, and stays", async () => {
    const client = ledger({ calls: 0 });
    vi.spyOn(client.api, "checkout").mockRejectedValue(Object.assign(new Error("x"), { appCode: "Billing", fields: { code: "Stripe" } }));
    show(client);
    fireEvent.click(await screen.findByRole("button", { name: "Buy 10 Cloud AI calls for $14" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Nothing was charged");
  });

  it("says when billing could not be read, and tries again", async () => {
    const client = ledger({ calls: 2 });
    const status = client.api.status;
    const spy = vi.spyOn(client.api, "status").mockRejectedValueOnce(new Error("offline"));
    show(client);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Billing couldn't finish this");
    spy.mockImplementation(status);
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect((await screen.findByTestId("cb-balance")).textContent).toBe("2 Cloud AI calls left");
  });

  it("not set up: nothing to buy, a quiet line for the owner only", async () => {
    const { unmount } = show(ledger({ configured: false, owner: true }));
    expect((await screen.findByTestId("billing-not-configured")).textContent).toContain("isn't charged and nothing is locked");
    expect(screen.queryByRole("button", { name: /Buy/ })).toBeNull();
    expect(screen.queryByTestId("cb-balance")).toBeNull();
    unmount();
    localStorage.clear();
    show(ledger({ configured: false, owner: false }));
    await waitFor(() => expect(screen.getByTestId("billing-page").getAttribute("data-testid")).toBe("billing-page"));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("billing-not-configured")).toBeNull();
    expect(screen.queryByRole("button", { name: /Buy/ })).toBeNull();
  });

  it("shows prices without buying to someone who may not buy", async () => {
    show(ledger({ calls: 1, canBuy: false, owner: false }));
    await screen.findByTestId("cb-balance");
    expect(screen.queryByRole("button", { name: /Buy/ })).toBeNull();
    expect(screen.getByText(/Only the workspace's owner and members can buy calls/)).toBeTruthy();
  });

  it("asks for a workspace when none is open", () => {
    show(ledger({ calls: 1 }), null);
    expect(screen.getByText(/Open a workspace to see its Cloud AI calls/)).toBeTruthy();
    expect(screen.queryByTestId("cb-balance")).toBeNull();
  });

  it("says when the workspace has no Billing member yet", async () => {
    const client = ledger({ calls: 0 });
    vi.spyOn(client.api, "status").mockResolvedValue({ linked: false, account: null, canBuy: true, canManage: true, owner: true });
    show(client);
    expect((await screen.findByTestId("billing-not-linked")).textContent).toContain("Update it to the latest Sylence");
  });
});

describe("its address", () => {
  it("is #/billing, and the old Plan links land there with billing on (on Profile with it off)", () => {
    expect(routeHash({ page: "billing" })).toBe("#/billing");
    const page = BILLING_ENABLED ? "billing" : "profile";
    for (const hash of ["#/billing", "#/plan", "#/credits", "#/w/app1/billing"]) expect(parseRoute(hash)).toEqual({ page });
  });
});
