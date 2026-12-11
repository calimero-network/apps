import { describe, expect, it } from "vitest";
import { entitlementStatus, formatMoney, num, perInterval, perUnit, planNamesOf, unitsLabel, untilDate } from "./format";
import { pack, plan } from "./testing";

const calls = { one: "call", other: "calls" };

describe("prices", () => {
  it("reads an amount in the currency's smallest unit with Intl", () => {
    expect(formatMoney("1400", "usd", "en-US")).toBe("$14");
    expect(formatMoney(1450, "usd", "en-US")).toBe("$14.50");
    expect(formatMoney("1400", "jpy", "en-US")).toBe("¥1,400");
    expect(formatMoney("999", "eur", "de-DE")).toMatch(/^9,99\s€$/);
    expect(formatMoney(null, "usd")).toBeNull();
    expect(formatMoney("", "usd")).toBeNull();
  });

  it("falls back for a currency Intl does not know", () => {
    expect(formatMoney(500, "zzzz", "en-US")).toMatch(/5/);
    // No currency, no guess at one.
    expect(formatMoney(1400, "", "en-US")).toBeNull();
  });

  it("names each plan as the catalog sells it", () => {
    expect(planNamesOf([pack("p1", 10, 1400), plan("p2", 9900, { entitlement: "team", productName: "Team" })])).toEqual({ team: "Team" });
    expect(planNamesOf([])).toEqual({});
  });

  it("says what a unit costs and how often a plan renews", () => {
    expect(perUnit(pack("p", 10, 1400), calls, "en-US")).toBe("$1.40 per call");
    expect(perUnit({ ...pack("p", 10, 1400), units: null }, calls)).toBeNull();
    expect(perUnit({ ...pack("p", 10, 1400), unitAmount: null }, calls)).toBeNull();
    expect(perInterval(plan("x", 900).interval)).toBe("/ month");
    expect(perInterval(null)).toBe("");
    expect(perInterval("fortnight")).toBe("/ fortnight");
  });

  it("counts units in words", () => {
    expect(unitsLabel(1, calls, "en-US")).toBe("1 call");
    expect(unitsLabel(1250, calls, "en-US")).toBe("1,250 calls");
    expect(unitsLabel(0, calls, "en-US")).toBe("0 calls");
  });

  it("reads numbers sent as strings", () => {
    expect(num("12")).toBe(12);
    expect(num(3)).toBe(3);
    expect(num("x")).toBe(0);
    expect(num(undefined)).toBe(0);
  });
});

describe("plans", () => {
  it("names each subscription status and how it stands", () => {
    const of = (status: string) => entitlementStatus({ name: "pro", status, until: null });
    expect(of("active")).toEqual({ label: "Active", tone: "ok" });
    expect(of("trialing")).toEqual({ label: "Trial", tone: "ok" });
    expect(of("past_due").tone).toBe("warn");
    expect(of("unpaid").tone).toBe("warn");
    expect(of("lapsed").tone).toBe("warn");
    expect(of("canceled")).toEqual({ label: "Ended", tone: "off" });
    expect(of("paused").label).toBe("paused");
  });

  it("dates the end of a period", () => {
    expect(untilDate("1700000000000", "en-US")).toMatch(/2023/);
    expect(untilDate(null)).toBeNull();
  });
});
