import { describe, expect, it, vi } from "vitest";
import { accountPlan, buildFlag, planOf } from "./billing";
import { creditsLink } from "./appHost";

const auth = { session: { accountId: "a", sessionToken: "tok", refreshToken: "r", expiresAt: 2e12 }, nodeUrl: "https://node.example" };

describe("plan and Cloud AI credits", () => {
  it("is off unless the build turns it on", () => {
    expect(buildFlag("VITE_SYLENCE_BILLING", {})).toBe(false);
    for (const v of ["", "0", "false", "off"]) expect(buildFlag("VITE_SYLENCE_BILLING", { VITE_SYLENCE_BILLING: v })).toBe(false);
    for (const v of ["1", "true", "ON", " yes "]) expect(buildFlag("VITE_SYLENCE_BILLING", { VITE_SYLENCE_BILLING: v })).toBe(true);
  });

  it("turns Cloud AI on with VITE_SYLENCE_CLOUD_AI, off by default", async () => {
    const ready = async (value: string) => {
      vi.stubEnv("VITE_SYLENCE_CLOUD_AI", value);
      vi.resetModules();
      return (await import("./messages")).CLOUD_AI_READY;
    };
    try {
      expect(await ready("")).toBe(false);
      expect(await ready("1")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("reads the workspace's calls through the background, the trial still to come included", async () => {
    const account = (calls: number, configured = true) => ({ balances: { calls }, entitlements: [], hasCustomer: false, openSessions: 0, configured });
    const ask = vi.fn(async () => ({ linked: true, account: account(3), trialCalls: 2, canBuy: true, owner: false }));
    expect(await accountPlan(auth, ask)).toEqual({ plan: "cloud", credits: 5, configured: true });
    expect(ask).toHaveBeenCalledWith({ type: "billingStatus" });
    expect(planOf({ linked: true, account: account(0), trialCalls: 0 })).toEqual({ plan: "free", credits: 0, configured: true });
    // Not set up, or no Billing member: nothing charged, the trial not counted.
    expect(planOf({ linked: true, account: account(0, false), trialCalls: 2 })).toEqual({ plan: "free", credits: 0, configured: false });
    expect(planOf({ linked: false, account: null, trialCalls: 0 })).toEqual({ plan: "free", credits: 0, configured: false });
  });

  it("opens the web app's Billing page to buy calls", () => {
    expect(creditsLink({ origin: "https://sylence.example", version: "0.2.0" })).toBe("https://sylence.example/0.2.0/#/billing");
    expect(creditsLink({ origin: "http://localhost:5173", version: null })).toBe("http://localhost:5173/#/billing");
  });
});
