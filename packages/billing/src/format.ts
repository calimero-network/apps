import type { CatalogProduct, Entitlement } from "./types";
import type { UnitNames } from "./errors";

/** A number Billing sent as a number or a string; 0 when it doesn't read. */
export function num(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : 0;
}

/** `n` units in words: "1 call", "1,250 calls". */
export function unitsLabel(n: number, units: UnitNames, locale?: string): string {
  return `${n.toLocaleString(locale)} ${n === 1 ? units.one : units.other}`;
}

/** The digits after the point in `currency` (2 for USD, 0 for JPY), as Intl knows them. */
function fractionDigits(currency: string, locale?: string): number {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/**
 * An amount in the currency's smallest unit as the person reads it: 1400 USD is "$14", 1450
 * is "$14.50", 1400 JPY is "¥1,400". Whole amounts drop their zeros. `null` for no amount.
 */
export function formatMoney(minor: unknown, currency: string, locale?: string): string | null {
  if (minor === null || minor === undefined || minor === "") return null;
  const code = (currency || "usd").toUpperCase();
  const digits = fractionDigits(code, locale);
  const amount = num(minor) / 10 ** digits;
  const whole = Number.isInteger(amount);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: whole ? 0 : digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${amount.toFixed(whole ? 0 : digits)} ${code}`;
  }
}

const INTERVALS: Record<string, string> = { day: "day", week: "week", month: "month", year: "year" };

/** "/ month" for a subscription, "" for a one-time price. */
export function perInterval(interval: string | null | undefined): string {
  return interval ? `/ ${INTERVALS[interval] ?? interval}` : "";
}

/** Whether a product renews. */
export const isSubscription = (p: CatalogProduct) => Boolean(p.interval);

/** "$1.40 per call", for a product that adds units; `null` otherwise. */
export function perUnit(p: CatalogProduct, units: UnitNames, locale?: string): string | null {
  const count = num(p.units);
  if (!count || p.unitAmount === null || p.unitAmount === undefined) return null;
  const each = formatMoney(Math.round(num(p.unitAmount) / count), p.currency, locale);
  return each ? `${each} per ${units.one}` : null;
}

/** An entitlement's status in words, and whether it is in good standing. */
export function entitlementStatus(e: Entitlement): { label: string; tone: "ok" | "warn" | "off" } {
  switch (e.status) {
    case "active":
      return { label: "Active", tone: "ok" };
    case "trialing":
      return { label: "Trial", tone: "ok" };
    case "past_due":
    case "unpaid":
    case "incomplete":
      return { label: "Payment due", tone: "warn" };
    case "lapsed":
      return { label: "Renewal not confirmed", tone: "warn" };
    case "canceled":
    case "incomplete_expired":
      return { label: "Ended", tone: "off" };
    default:
      return { label: e.status.replace(/_/g, " "), tone: "off" };
  }
}

/** The end of a paid period as a date, or `null`. */
export function untilDate(until: unknown, locale?: string): string | null {
  const ms = num(until);
  if (!ms) return null;
  return new Date(ms).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
}
