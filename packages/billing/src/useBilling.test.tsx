import { StrictMode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanReturn, isPaymentPageUrl, readReturn, resetConfirmationsForTests, returnUrlFor, useBilling, type UseBillingOptions } from "./useBilling";
import { account, fakeApi, pack } from "./testing";

afterEach(resetConfirmationsForTests);

const PAGE = "https://sylence.example/app/#/billing";

/** The hook on a page at `href`, with navigation and URL changes recorded. */
function setup(href: string, api = fakeApi({ catalog: [pack("price_10", 10, 1400)] }), strict = false) {
  let url = href;
  const navigate = vi.fn();
  const replaceUrl = vi.fn((u: string) => {
    url = u;
  });
  const options: UseBillingOptions = { href: () => url, navigate, replaceUrl, returnHash: "#/billing", units: { one: "call", other: "calls" } };
  const hook = renderHook(() => useBilling(api.api, options), strict ? { wrapper: StrictMode } : undefined);
  return { ...hook, api, navigate, replaceUrl, url: () => url };
}

describe("return URLs", () => {
  it("marks a return, keeps the page's route, and is cleaned after", () => {
    const back = returnUrlFor("https://a.example/p/?x=1#/meetings", "#/billing");
    expect(back).toBe("https://a.example/p/?x=1&billing_return=1#/billing");
    // Billing adds the session before the fragment.
    const paid = "https://a.example/p/?x=1&billing_return=1&billing_session=cs_1#/billing";
    expect(readReturn(paid)).toEqual({ sessionId: "cs_1", returned: true });
    expect(readReturn(back)).toEqual({ sessionId: null, returned: true });
    expect(readReturn("https://a.example/p/#/billing")).toEqual({ sessionId: null, returned: false });
    expect(cleanReturn(paid)).toBe("https://a.example/p/?x=1#/billing");
    expect(returnUrlFor("https://a.example/?billing_session=old")).toBe("https://a.example/?billing_return=1");
  });
});

describe("useBilling", () => {
  it("reads the account and the catalog", async () => {
    const api = fakeApi({ status: { account: account({ balances: { calls: 3 } }) }, catalog: [pack("price_10", 10, 1400)] });
    const { result } = setup(PAGE, api);
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.configured).toBe(true);
    expect(result.current.balance("calls")).toBe(3);
    expect(result.current.balance("other")).toBe(0);
    expect(result.current.catalog).toHaveLength(1);
    expect(result.current.returned).toBeNull();
  });

  it("asks for no catalog while billing is not set up", async () => {
    const api = fakeApi({ status: { account: account({ configured: false }) } });
    const { result } = setup(PAGE, api);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.configured).toBe(false);
    expect(api.calls("catalog")).toHaveLength(0);
  });

  it("reads nothing with billing off", () => {
    const { result } = renderHook(() => useBilling(null));
    expect(result.current.loading).toBe(false);
    expect(result.current.status).toBeNull();
  });

  it("says why the billing could not be read, and reads again", async () => {
    const api = fakeApi();
    api.state.fail.status = new Error("offline");
    const { result } = setup(PAGE, api);
    await waitFor(() => expect(result.current.loadError?.code).toBe("Failed"));
    delete api.state.fail.status;
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.status).not.toBeNull());
    expect(result.current.loadError).toBeNull();
  });

  it("buys by leaving for the checkout, with a return URL to this page", async () => {
    const { result, navigate, api } = setup("https://sylence.example/app/#/meetings");
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.buy("price_10"));
    expect(api.calls("checkout")[0]?.args).toEqual(["price_10", "https://sylence.example/app/?billing_return=1#/billing"]);
    expect(navigate).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_price_10");
    expect(result.current.busy).toBe("price_10");
  });

  it("keeps the person on the page with the reason when a checkout is refused", async () => {
    const { result, navigate, api } = setup(PAGE);
    api.state.fail.checkout = Object.assign(new Error("x"), { appCode: "Billing", fields: { code: "Stripe" } });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.buy("price_10"));
    expect(navigate).not.toHaveBeenCalled();
    expect(result.current.actionError?.code).toBe("Stripe");
    expect(result.current.busy).toBeNull();
  });

  it("opens only a web page: a checkout answered with any other address is not followed", async () => {
    const api = fakeApi({ catalog: [pack("price_10", 10, 1400)] });
    api.api.checkout = async () => ({ url: "javascript:alert(1)", sessionId: "cs_x" });
    const { result, navigate } = setup(PAGE, api);
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.buy("price_10"));
    expect(navigate).not.toHaveBeenCalled();
    expect(result.current.actionError?.code).toBe("Failed");
    expect(isPaymentPageUrl("https://checkout.stripe.com/c/pay/cs_1")).toBe(true);
    expect(isPaymentPageUrl("http://localhost:5173/?billing_session=cs_1")).toBe(true);
    for (const bad of ["http://checkout.example/", "data:text/html,x", "//evil.example", "not a url"]) {
      expect(isPaymentPageUrl(bad)).toBe(false);
    }
  });

  it("confirms a paid checkout once on return and cleans the URL", async () => {
    const paid = account({ balances: { calls: 10 }, hasCustomer: true });
    const api = fakeApi({ status: { account: paid } });
    const { result, replaceUrl, url } = setup("https://sylence.example/app/?billing_return=1&billing_session=cs_1#/billing", api, true);
    await waitFor(() => expect(result.current.returned?.kind).toBe("success"));
    expect(api.calls("confirm")).toEqual([{ method: "confirm", args: ["cs_1"] }]);
    expect(replaceUrl).toHaveBeenCalled();
    expect(url()).toBe("https://sylence.example/app/#/billing");
    expect(result.current.balance("calls")).toBe(10);
    act(() => result.current.dismissReturn());
    expect(result.current.returned).toBeNull();
  });

  it("confirms a session once however often the page mounts", async () => {
    const api = fakeApi();
    const href = "https://sylence.example/?billing_return=1&billing_session=cs_9#/billing";
    const first = setup(href, api);
    await waitFor(() => expect(first.result.current.returned?.kind).toBe("success"));
    const again = renderHook(() => useBilling(api.api, { href: () => href, replaceUrl: vi.fn() }));
    await waitFor(() => expect(again.result.current.returned?.kind).toBe("success"));
    expect(api.calls("confirm")).toHaveLength(1);
  });

  it("says a payment not credited yet is on its way, and checks again", async () => {
    const api = fakeApi();
    api.state.confirmApplied = false;
    const { result } = setup("https://sylence.example/?billing_return=1&billing_session=cs_2#/billing", api);
    await waitFor(() => expect(result.current.returned?.kind).toBe("pending"));
    await act(() => result.current.refresh());
    expect(api.calls("refresh")).toHaveLength(1);
    expect(result.current.returned).toBeNull();
    await waitFor(() => expect(api.calls("status").length).toBeGreaterThan(1));
  });

  it("tells a cancelled checkout apart from a visit", async () => {
    const { result, api, url } = setup("https://sylence.example/?billing_return=1#/billing");
    await waitFor(() => expect(result.current.returned?.kind).toBe("cancelled"));
    expect(api.calls("confirm")).toHaveLength(0);
    expect(url()).toBe("https://sylence.example/#/billing");
  });

  it("says why a return could not be confirmed, and lets a later visit try again", async () => {
    const api = fakeApi();
    api.state.fail.confirm = Object.assign(new Error("x"), { appCode: "NotThisInstance", fields: {} });
    const href = "https://sylence.example/?billing_return=1&billing_session=cs_3#/billing";
    const { result } = setup(href, api);
    await waitFor(() => expect(result.current.returned?.kind).toBe("error"));
    const returned = result.current.returned;
    expect(returned?.kind === "error" && returned.error.code).toBe("NotThisInstance");
    delete api.state.fail.confirm;
    const again = renderHook(() => useBilling(api.api, { href: () => href, replaceUrl: vi.fn() }));
    await waitFor(() => expect(again.result.current.returned?.kind).toBe("success"));
    expect(api.calls("confirm")).toHaveLength(2);
  });

  it("opens the customer portal and comes back to this page", async () => {
    const { result, navigate, api } = setup("https://sylence.example/app/#/billing");
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.manage());
    expect(api.calls("portal")[0]?.args).toEqual(["https://sylence.example/app/#/billing"]);
    expect(navigate).toHaveBeenCalledWith("https://billing.stripe.com/p/session/x");
  });

  it("says when there is nothing to manage", async () => {
    const { result, api } = setup(PAGE);
    api.state.fail.portal = Object.assign(new Error("x"), { appCode: "Billing", fields: { code: "NoCustomer" } });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.manage());
    expect(result.current.actionError?.code).toBe("NoCustomer");
  });

  it("reports a refresh that failed", async () => {
    const { result, api } = setup(PAGE);
    api.state.fail.refresh = new Error("offline");
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.refresh());
    expect(result.current.actionError?.code).toBe("Failed");
    expect(result.current.busy).toBeNull();
  });

  it("knows the plans in good standing", async () => {
    const api = fakeApi({
      status: {
        account: account({
          entitlements: [
            { name: "pro", status: "past_due", until: "1" },
            { name: "team", status: "canceled", until: "1" },
          ],
        }),
      },
    });
    const { result } = setup(PAGE, api);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.entitled("pro")).toBe(true);
    expect(result.current.entitled("team")).toBe(false);
    expect(result.current.entitled("other")).toBe(false);
  });
});
