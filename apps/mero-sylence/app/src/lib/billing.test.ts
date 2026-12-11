import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CALLS_PER_PACK,
  MOCK_CATALOG,
  PACK_PRICE_CENTS,
  balanceOf,
  billing,
  bindBillingWorkspace,
  buildFlag,
  canAffordRun,
  dollars,
  gateCloudAiCalls,
  gateCloudAiRun,
  meetingShape,
  mockBilling,
  runCredits,
  setBillingForTests,
  sylenceBilling,
  type BillingClient,
} from "./billing";
import { aiFailureNotice } from "./analyzeWith";
import type { MeroSylenceClient } from "../sylenceApi";

afterEach(() => {
  localStorage.clear();
  bindBillingWorkspace(null);
  setBillingForTests(undefined);
});

/** The mock with `calls` bought and no trial. */
function withCalls(calls: number, over: Parameters<typeof mockBilling>[1] = {}): BillingClient {
  return mockBilling(localStorage, { ...over, start: { trial: 0, calls, ...over.start } });
}

describe("what Cloud AI costs", () => {
  it("is $14 for 10 calls on the landing page, and a call is one meeting whatever its length", () => {
    expect([CALLS_PER_PACK, PACK_PRICE_CENTS]).toEqual([10, 1_400]);
    expect(runCredits({ minutes: 12, people: 2 })).toBe(1);
    expect(runCredits({ minutes: 240, people: 40 })).toBe(1);
    expect(dollars(1_400)).toBe("$14");
    expect(dollars(1_250)).toBe("$12.50");
  });

  it("reads a meeting's length and people from its transcript", () => {
    const segs = [
      { startMs: 1_000, endMs: 5_000, speaker: "you", name: "" },
      { startMs: 6_000, endMs: 30 * 60_000 + 1_000, speaker: "others", name: "Eve" },
      { startMs: 7_000, endMs: 9_000, speaker: "others", name: "Eve " },
    ];
    expect(meetingShape(segs)).toEqual({ minutes: 30, people: 2 });
    expect(meetingShape([])).toEqual({ minutes: 0, people: 0 });
    expect(meetingShape(segs, () => "one").people).toBe(1);
  });
});

describe("a build flag", () => {
  it("is off unless set to 1, true, on or yes", () => {
    expect(buildFlag("VITE_SYLENCE_BILLING", {})).toBe(false);
    for (const v of ["", "0", "false", "off"]) expect(buildFlag("VITE_SYLENCE_BILLING", { VITE_SYLENCE_BILLING: v })).toBe(false);
    for (const v of ["1", "true", "ON", " yes "]) expect(buildFlag("VITE_SYLENCE_BILLING", { VITE_SYLENCE_BILLING: v })).toBe(true);
  });

  it("turns Cloud AI on with VITE_SYLENCE_CLOUD_AI, off by default", async () => {
    const ready = async (value: string) => {
      vi.stubEnv("VITE_SYLENCE_CLOUD_AI", value);
      vi.resetModules();
      return (await import("./analyzeWith")).CLOUD_AI_READY;
    };
    try {
      expect(await ready("")).toBe(false);
      expect(await ready("1")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("the mock (preview) client", () => {
  it("starts set up with the trial still to come; a checkout returns as the payment page would and adds its calls once", async () => {
    const b = mockBilling();
    expect(b.mock).toBe(true);
    expect(await b.balance()).toEqual({ configured: true, credits: 2, trial: 2 });
    expect(await b.api.catalog()).toEqual(MOCK_CATALOG);
    const { url, sessionId } = await b.api.checkout("price_mock_10", "https://sylence.example/?billing_return=1#/billing");
    expect(url).toBe(`https://sylence.example/?billing_return=1&billing_session=${sessionId}#/billing`);
    expect((await b.api.status()).account?.openSessions).toBe(1);
    const confirmed = await b.api.confirm(sessionId);
    expect(confirmed.applied).toBe(true);
    expect(confirmed.account.balances.calls).toBe(10);
    expect(confirmed.account.hasCustomer).toBe(true);
    expect((await b.api.confirm(sessionId)).applied).toBe(false);
    expect((await b.balance()).credits).toBe(12);
    // Kept in this browser.
    expect((await mockBilling().balance()).credits).toBe(12);
  });

  it("sends the checkout through the page the test names, refuses an unknown price, and opens the portal only after a purchase", async () => {
    const b = withCalls(0, { checkoutUrl: (back) => `https://checkout.stripe.com/c/pay/x?mock_return=${encodeURIComponent(back)}` });
    const { url } = await b.api.checkout("price_mock_50", "https://a.example/#/billing");
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.com\/c\/pay\/x\?mock_return=/);
    await expect(b.api.checkout("price_gone", "https://a.example/")).rejects.toMatchObject({ appCode: "Billing", fields: { code: "UnknownPrice" } });
    await expect(b.api.portal("https://a.example/")).rejects.toMatchObject({ fields: { code: "NoCustomer" } });
  });

  it("sells nothing and locks nothing while not set up", async () => {
    const b = mockBilling(localStorage, { start: { configured: false } });
    expect(await b.balance()).toEqual({ configured: false, credits: 0, trial: 0 });
    expect(await b.api.catalog()).toEqual([]);
    expect(await gateCloudAiRun(b, { minutes: 5, people: 2 }, "m1")).toEqual({ ok: true, cost: 0, balance: null });
    expect(await canAffordRun(b, { minutes: 5, people: 2 })).toBe(true);
  });

  it("uses the trial first when no call was bought, as the backend grants it", async () => {
    const b = mockBilling();
    await gateCloudAiRun(b, { minutes: 5, people: 2 }, "m1");
    expect(await b.balance()).toEqual({ configured: true, credits: 1, trial: 0 });
    await gateCloudAiRun(b, { minutes: 5, people: 2 }, "m2");
    expect((await b.balance()).credits).toBe(0);
  });
});

describe("the check before a Cloud AI run", () => {
  const hour = { minutes: 50, people: 3 };

  it("refuses when no calls are left, and takes nothing", async () => {
    const b = withCalls(0);
    const check = await gateCloudAiRun(b, hour, "m1");
    expect(check).toMatchObject({ ok: false, cost: 1, balance: 0, code: "no_credits" });
    expect(!check.ok && check.message).toBe("Out of Cloud AI calls: this workspace has none left. Buy more on the Billing page, or use the free local models.");
    expect(await b.covers("m1")).toBe(false);
    expect(await canAffordRun(b, hour)).toBe(false);
  });

  it("lets a call start when one is left; the mock takes it as the backend would", async () => {
    const b = withCalls(10);
    expect(await canAffordRun(b, hour)).toBe(true);
    expect(await gateCloudAiRun(b, hour, "m1")).toEqual({ ok: true, cost: 1, balance: 10 });
    expect((await b.balance()).credits).toBe(9);
  });

  it("analyzing the same call again takes nothing, even with no calls left", async () => {
    const b = withCalls(1);
    await gateCloudAiRun(b, hour, "m1");
    expect(await gateCloudAiRun(b, hour, "m1")).toEqual({ ok: true, cost: 0, balance: 0 });
    expect((await b.balance()).credits).toBe(0);
  });

  it("lets the run go when billing is off or can't be read: the backend decides", async () => {
    expect(await gateCloudAiRun(null, hour, "m1")).toEqual({ ok: true, cost: 0, balance: null });
    const down: BillingClient = { ...withCalls(0), balance: () => Promise.reject(new Error("offline")) };
    expect(await gateCloudAiRun(down, hour, "m1")).toMatchObject({ ok: true, balance: null });
    expect(await canAffordRun(down, hour)).toBe(true);
  });

  it("is shown as a callout with the way to buy", () => {
    expect(aiFailureNotice("no_credits")).toMatchObject({ title: "Out of Cloud AI calls", buyCredits: true });
  });
});

describe("an interview review with Cloud AI", () => {
  it("uses one call per call reviewed, skips calls that already used one, and refuses up front if short", async () => {
    const empty = withCalls(0);
    const short = await gateCloudAiCalls(empty, ["a", "b"]);
    expect(short).toMatchObject({ ok: false, cost: 2, balance: 0 });
    expect(!short.ok && short.message).toBe(
      "Out of Cloud AI calls: this review needs 2 calls and this workspace has none left. Buy more on the Billing page, or review on this computer for free.",
    );
    localStorage.clear();
    const b = withCalls(10);
    // "a" was already analyzed: only "b" and "c" are due.
    await gateCloudAiRun(b, { minutes: 30, people: 2 }, "a");
    expect(await gateCloudAiCalls(b, ["a", "b", "c", "c"])).toEqual({ ok: true, cost: 2, balance: 9 });
    expect((await b.balance()).credits).toBe(7);
    // Reviewing the same calls again is free.
    expect(await gateCloudAiCalls(b, ["a", "b", "c"])).toEqual({ ok: true, cost: 0, balance: 7 });
    expect(await gateCloudAiCalls(null, ["x"])).toEqual({ ok: true, cost: 0, balance: null });
  });
});

describe("the workspace's billing through Sylence", () => {
  /** A Sylence client answering billing from `status`. */
  function sylence(status: Record<string, unknown>, call: Record<string, string> = {}) {
    const asked: string[] = [];
    const client = {
      billingStatus: async () => (asked.push("billingStatus"), status),
      billingCatalog: async () => (asked.push("billingCatalog"), MOCK_CATALOG),
      billingCheckout: async (a: { priceId: string; returnUrl: string }) => (asked.push(`checkout ${a.priceId} ${a.returnUrl}`), { url: "https://pay", sessionId: "cs_1" }),
      billingConfirm: async (a: { sessionId: string }) => (asked.push(`confirm ${a.sessionId}`), { applied: true, account: status.account }),
      billingPortal: async (a: { returnUrl: string }) => (asked.push(`portal ${a.returnUrl}`), { url: "https://portal" }),
      billingRefresh: async () => (asked.push("refresh"), { checked: "session", applied: true }),
      cloudAiCall: async (a: { meetingId: string }) => call[a.meetingId] ?? "none",
    };
    return { client: client as unknown as MeroSylenceClient, asked };
  }
  const account = (calls: number, configured = true) => ({ balances: { calls }, entitlements: [], hasCustomer: false, openSessions: 0, configured });

  it("reads the calls left with the trial still to come, and a meeting's call", async () => {
    const s = sylence({ linked: true, account: account(3), trialCalls: 2, canBuy: true, owner: true }, { m1: "charged", m2: "held", m3: "free" });
    const b = sylenceBilling(() => s.client);
    expect(b.mock).toBe(false);
    expect(await b.balance()).toEqual({ configured: true, credits: 5, trial: 2 });
    expect(await b.covers("m1")).toBe(true);
    expect(await b.covers("m2")).toBe(true);
    expect(await b.covers("m3")).toBe(false);
    expect(await b.covers("m4")).toBe(false);
    expect(await b.api.status()).toEqual({ linked: true, account: account(3), trialUnits: 2, canBuy: true, owner: true });
  });

  it("passes the page's calls on to Sylence's methods", async () => {
    const s = sylence({ linked: true, account: account(0), trialCalls: 0, canBuy: true, owner: false });
    const api = sylenceBilling(() => s.client).api;
    await api.catalog();
    await api.checkout("price_1", "https://a/#/billing");
    await api.confirm("cs_1");
    await api.portal("https://a/");
    expect(await api.refresh()).toEqual({ checked: "session", applied: true, error: null });
    expect(s.asked).toEqual(["billingCatalog", "checkout price_1 https://a/#/billing", "confirm cs_1", "portal https://a/", "refresh"]);
  });

  it("charges nothing for a workspace with no Billing member or billing not set up", async () => {
    expect(balanceOf({ linked: false, account: null, trialUnits: 2 })).toEqual({ configured: false, credits: 0, trial: 0 });
    expect(balanceOf({ linked: true, account: account(4, false), trialUnits: 2 })).toEqual({ configured: false, credits: 4, trial: 0 });
    const none = sylenceBilling(() => null);
    await expect(none.balance()).rejects.toThrow(/Open a workspace/);
    expect(await none.covers("m1")).toBe(false);
  });

  it("goes through the open workspace bound by the workspace view", async () => {
    vi.stubEnv("VITE_SYLENCE_BILLING", "1");
    vi.resetModules();
    try {
      const fresh = await import("./billing");
      const s = sylence({ linked: true, account: account(7), trialCalls: 0, canBuy: true, owner: true });
      fresh.bindBillingWorkspace(s.client);
      expect((await fresh.billing()!.balance()).credits).toBe(7);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("is off with billing off in the build", async () => {
    vi.stubEnv("VITE_SYLENCE_BILLING", "");
    vi.resetModules();
    try {
      const fresh = await import("./billing");
      expect(fresh.billing()).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
    expect(typeof billing).toBe("function");
  });
});
