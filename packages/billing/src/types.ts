/**
 * What Calimero's Billing (`com.calimero.billing`) answers, as its ABI writes it. An app
 * sells through its developer's own Stripe; each workspace has its own Billing member,
 * which keeps the workspace's balances (units such as Cloud AI calls) and entitlements
 * (plans). Amounts are in the currency's smallest unit; 64-bit numbers arrive as strings.
 */

/** One entitlement the workspace has: a plan, or a feature bought once. */
export interface Entitlement {
  name: string;
  /** `active` for one bought once; else its subscription's status: `active`, `trialing`, `past_due`, `canceled`, `unpaid`, `incomplete`, or `lapsed`. */
  status: string;
  /** The end of the paid period, in ms (a string); `null` for good. */
  until?: string | number | null;
}

/** What a workspace has. */
export interface Account {
  /** Units left on each balance, held units not included. */
  balances: Record<string, number | string>;
  entitlements: Entitlement[];
  /** Whether the workspace bought something: the customer portal opens only then. */
  hasCustomer: boolean;
  /** Checkouts started and not settled yet. */
  openSessions: number;
  /** Whether the developer has connected Stripe and offers a product: until then nothing is charged or locked. */
  configured: boolean;
}

/** A product the developer offers. */
export interface CatalogProduct {
  priceId: string;
  productName: string;
  description?: string | null;
  /** In the currency's smallest unit (a string); `null` for a price the payment service computes. */
  unitAmount?: string | number | null;
  /** ISO 4217, lowercase. */
  currency: string;
  /** `day`, `week`, `month` or `year` for a subscription; `null` for a one-time purchase. */
  interval?: string | null;
  /** The balance it adds `units` to. */
  balance?: string | null;
  units?: number | null;
  /** The entitlement it turns on. */
  entitlement?: string | null;
  /** For a subscription with units: `reset` or `add` each period. */
  period?: string | null;
}

export interface CheckoutResult {
  url: string;
  sessionId: string;
}

export interface ConfirmResult {
  /** Whether this call credited the session; `false` when credited before, not paid yet, or expired. */
  applied: boolean;
  account: Account;
}

export interface PortalResult {
  url: string;
}

export interface RefreshResult {
  checked: string;
  applied: boolean;
  error?: string | null;
}

/**
 * The workspace's billing as a page shows it: the member's account (none when the
 * workspace has no Billing member), and what the person may do.
 */
export interface BillingStatus {
  /** Whether the workspace has a Billing member. */
  linked: boolean;
  account: Account | null;
  /** Free units the workspace still gets when it first runs out (an app's trial); 0 when none. */
  trialUnits: number;
  /** Whether the person may buy and manage billing (the workspace's owner and members). */
  canBuy: boolean;
  /** Whether the person owns the workspace. */
  owner: boolean;
}
