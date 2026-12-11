import { describe, expect, it } from "vitest";
import { billingCodeOf, billingErrorOf, billingMessage } from "./errors";

const appError = (appCode: string, fields: Record<string, unknown> = {}) => Object.assign(new Error(appCode), { appCode, fields });
const calls = { one: "call", other: "calls" };

describe("billing refusals", () => {
  it("reads a code from the member, from an app's pass-through and from a passed-on xcall", () => {
    expect(billingCodeOf(appError("NoCredits", { balance: "calls" }))).toBe("NoCredits");
    expect(billingCodeOf(appError("Billing", { code: "NotEntitled", message: "NotEntitled: pro" }))).toBe("NotEntitled");
    expect(billingCodeOf(appError("XcallFailed", { code: "Stripe" }))).toBe("Stripe");
    expect(billingCodeOf(appError("Billing", { code: "Weird" }))).toBe("Failed");
    // An app's own refusals are its own to read: nothing app-specific is known here.
    expect(billingCodeOf(appError("CloudAi", { code: "no_credits" }))).toBeNull();
    expect(billingCodeOf(appError("Billing", { code: "NotApproved", message: "NotApproved: x" }))).toBe("NotApproved");
    expect(billingCodeOf(appError("Fetch", { message: "AwaitingApproval: api.stripe.com" }))).toBe("AwaitingApproval");
    expect(billingCodeOf(appError("Fetch", { message: "EgressOff: off" }))).toBe("EgressOff");
    expect(billingCodeOf(appError("Fetch", { message: "timeout" }))).toBe("Failed");
    expect(billingCodeOf(new Error("offline"))).toBeNull();
    expect(billingCodeOf("text")).toBeNull();
  });

  it("puts every code in words, naming the app's units", () => {
    expect(billingMessage("NoCredits", calls)).toBe("This workspace has no calls left. Buy more to keep going.");
    for (const code of ["NotEntitled", "NotConfigured", "Stripe", "NoCustomer", "UnknownPrice", "NotThisInstance", "TooMany", "NotLinked", "NotApproved", "AwaitingApproval", "EgressOff", "Forbidden", "Failed"] as const) {
      const words = billingMessage(code, calls);
      expect(words.length).toBeGreaterThan(20);
      expect(words).not.toMatch(/stripe|undefined/i);
    }
  });

  it("turns any error into one to show", () => {
    expect(billingErrorOf(appError("Stripe", { status: 402 })).code).toBe("Stripe");
    expect(billingErrorOf(appError("Forbidden", { message: "only members" })).code).toBe("Forbidden");
    expect(billingErrorOf(new Error("Failed to fetch"))).toEqual({ code: "Failed", message: billingMessage("Failed") });
  });
});
