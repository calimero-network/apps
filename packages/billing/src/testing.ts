import type { BillingApi } from "./api";
import type { Account, BillingStatus, CatalogProduct } from "./types";

/** An account as Billing answers it, with `over` on top. */
export function account(over: Partial<Account> = {}): Account {
  return { balances: {}, entitlements: [], hasCustomer: false, openSessions: 0, configured: true, ...over };
}

/** A pack of `units` units for `amount` minor units. */
export function pack(priceId: string, units: number, amount: number, over: Partial<CatalogProduct> = {}): CatalogProduct {
  return {
    priceId,
    productName: `${units} calls`,
    description: null,
    unitAmount: String(amount),
    currency: "usd",
    interval: null,
    balance: "calls",
    units,
    entitlement: null,
    period: null,
    ...over,
  };
}

/** A plan renewing every `interval`. */
export function plan(priceId: string, amount: number, over: Partial<CatalogProduct> = {}): CatalogProduct {
  return pack(priceId, 100, amount, { productName: "Pro", interval: "month", period: "reset", ...over });
}

/** A {@link BillingApi} answering from what the test sets, recording what it was asked. */
export function fakeApi(start: { status?: Partial<BillingStatus>; catalog?: CatalogProduct[] } = {}) {
  const asked: { method: string; args: unknown[] }[] = [];
  const state = {
    status: { linked: true, account: account(), canBuy: true, canManage: false, owner: false, ...start.status } as BillingStatus,
    catalog: start.catalog ?? [],
    fail: {} as Partial<Record<keyof BillingApi, unknown>>,
    confirmApplied: true,
  };
  const answer = <T>(method: keyof BillingApi, args: unknown[], value: () => T): Promise<T> => {
    asked.push({ method, args });
    const err = state.fail[method];
    return err === undefined ? Promise.resolve(value()) : Promise.reject(err);
  };
  const api: BillingApi = {
    status: () => answer("status", [], () => state.status),
    catalog: () => answer("catalog", [], () => state.catalog),
    checkout: (priceId, returnUrl) =>
      answer("checkout", [priceId, returnUrl], () => ({ url: `https://checkout.stripe.com/c/pay/cs_${priceId}`, sessionId: `cs_${priceId}` })),
    confirm: (sessionId) => answer("confirm", [sessionId], () => ({ applied: state.confirmApplied, account: state.status.account ?? account() })),
    portal: (returnUrl) => answer("portal", [returnUrl], () => ({ url: "https://billing.stripe.com/p/session/x" })),
    refresh: () => answer("refresh", [], () => ({ checked: "session", applied: true, error: null })),
  };
  return { api, asked, state, calls: (method: string) => asked.filter((a) => a.method === method) };
}
