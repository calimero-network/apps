import type { CatalogProduct, Entitlement } from "./types";
import type { UnitNames } from "./errors";
import { DEFAULT_LABELS, type BillingLabels } from "./labels";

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
 * is "$14.50", 1400 JPY is "¥1,400". Whole amounts drop their zeros. `null` for no amount
 * or no currency: Billing always sends the price's own.
 */
export function formatMoney(minor: unknown, currency: string, locale?: string): string | null {
  if (minor === null || minor === undefined || minor === "" || !currency) return null;
  const code = currency.toUpperCase();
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
export function entitlementStatus(
  e: Entitlement,
  words: BillingLabels["status"] = DEFAULT_LABELS.status,
): { label: string; tone: "ok" | "warn" | "off" } {
  switch (e.status) {
    case "active":
      return { label: words.active, tone: "ok" };
    case "trialing":
      return { label: words.trialing, tone: "ok" };
    case "past_due":
    case "unpaid":
    case "incomplete":
      return { label: words.paymentDue, tone: "warn" };
    case "lapsed":
      return { label: words.lapsed, tone: "warn" };
    case "canceled":
    case "incomplete_expired":
      return { label: words.ended, tone: "off" };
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

/**
 * Each entitlement's name as the developer's catalog sells it: the name of the product whose
 * price turns it on (`{ team: "Team" }`), so a plan reads as it does in the payment service.
 */
export function planNamesOf(catalog: readonly CatalogProduct[]): Record<string, string> {
  const names: Record<string, string> = {};
  for (const p of catalog) {
    if (p.entitlement && p.productName && !(p.entitlement in names)) names[p.entitlement] = p.productName;
  }
  return names;
}
