import { describe, expect, it, vi } from "vitest";
import { BILLING_PACKAGE, findBillingMember, memberApi } from "./api";

describe("the Billing member", () => {
  it("is found among the app's links, by name or by package", async () => {
    type Link = { name: string; package: string | null; app: string | null };
    const links = vi.fn(async (_: { app: string }): Promise<{ links: Link[] }> => ({
      links: [
        { name: "inference", package: "com.calimero.private-inference", app: "pi-1" },
        { name: "billing", package: BILLING_PACKAGE, app: "bill-1" },
      ],
    }));
    const client = { apps: { view: vi.fn(), call: vi.fn(), links } };
    expect(await findBillingMember(client, "app-1")).toBe("bill-1");
    expect(links).toHaveBeenCalledWith({ app: "app-1" });

    links.mockResolvedValueOnce({ links: [{ name: "pay", package: BILLING_PACKAGE, app: "bill-2" }] });
    expect(await findBillingMember(client, "app-1")).toBe("bill-2");
    links.mockResolvedValueOnce({ links: [{ name: "billing", package: BILLING_PACKAGE, app: null }] });
    expect(await findBillingMember(client, "app-1")).toBeNull();
    expect(await findBillingMember({ apps: { view: vi.fn(), call: vi.fn() } }, "app-1")).toBeNull();
  });

  it("is called directly by its methods for a session that reaches it", async () => {
    const view = vi.fn(async ({ method }: { method: string }) => ({ result: method === "account" ? { configured: true } : [] }));
    const call = vi.fn(async () => ({ result: { url: "https://x", sessionId: "cs_1" } }));
    const api = memberApi({ apps: { view, call } }, "bill-1");
    const status = await api.status();
    expect(status.linked).toBe(true);
    expect(status.account).toEqual({ configured: true });
    await api.catalog();
    await api.checkout("price_1", "https://app/#/billing");
    await api.confirm("cs_1");
    await api.portal("https://app/");
    await api.refresh();
    expect(view.mock.calls.map((c) => c[0])).toEqual([
      { app: "bill-1", method: "account", args: {} },
      { app: "bill-1", method: "catalog", args: {} },
    ]);
    expect(call.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { app: "bill-1", method: "checkout", args: { priceId: "price_1", returnUrl: "https://app/#/billing" } },
      { app: "bill-1", method: "confirm", args: { sessionId: "cs_1" } },
      { app: "bill-1", method: "portal", args: { returnUrl: "https://app/" } },
      { app: "bill-1", method: "refresh", args: {} },
    ]);
  });
});
