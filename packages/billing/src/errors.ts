/**
 * A billing refusal in words. Billing refuses by code (`NoCredits`, `NotEntitled`,
 * `NotConfigured`, `Stripe`, ...); an error reaches the page as mero-js's `AppError`
 * (`appCode`, `fields`) in one of three shapes, all read here:
 *
 * - from the Billing member itself: `appCode` is the code;
 * - through an app's pass-through: `appCode: "Billing"`, `fields.code` the code;
 * - passed on unchanged by an app: `appCode: "XcallFailed"`, `fields.code` the code.
 *
 * The node refuses the member's requests to the payment service until the organization has
 * approved its host for this release (`NotApproved`, `AwaitingApproval`), or while requests
 * outside the workspace are off (`EgressOff`); a `Fetch` refusal names which in its words.
 */
export type BillingCode =
  | "NoCredits"
  | "NotEntitled"
  | "NotConfigured"
  | "Stripe"
  | "NoCustomer"
  | "UnknownPrice"
  | "NotThisInstance"
  | "TooMany"
  | "NotLinked"
  | "NotApproved"
  | "AwaitingApproval"
  | "EgressOff"
  | "Forbidden"
  | "Failed";

const CODES: readonly string[] = [
  "NoCredits",
  "NotEntitled",
  "NotConfigured",
  "Stripe",
  "NoCustomer",
  "UnknownPrice",
  "NotThisInstance",
  "TooMany",
  "NotLinked",
  "NotApproved",
  "AwaitingApproval",
  "EgressOff",
  "Forbidden",
];

export interface BillingError {
  code: BillingCode;
  /** The sentence to show. */
  message: string;
}

/** How an app names its units: `{ one: "call", other: "calls" }`. */
export interface UnitNames {
  one: string;
  other: string;
}

export const DEFAULT_UNITS: UnitNames = { one: "credit", other: "credits" };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** The billing code an error carries, or `null` for any other error. */
export function billingCodeOf(e: unknown): BillingCode | null {
  if (!isObject(e)) return null;
  const appCode = e.appCode;
  const fields = isObject(e.fields) ? e.fields : {};
  if (typeof appCode === "string" && CODES.includes(appCode)) return appCode as BillingCode;
  if ((appCode === "Billing" || appCode === "XcallFailed") && typeof fields.code === "string") {
    return CODES.includes(fields.code) ? (fields.code as BillingCode) : "Failed";
  }
  if (appCode === "CloudAi" && fields.code === "no_credits") return "NoCredits";
  if (appCode === "Fetch") {
    const words = JSON.stringify(fields);
    return (["NotApproved", "AwaitingApproval", "EgressOff"] as const).find((c) => words.includes(c)) ?? "Failed";
  }
  return null;
}

/** What each code means for the person, in one or two sentences. */
export function billingMessage(code: BillingCode, units: UnitNames = DEFAULT_UNITS): string {
  switch (code) {
    case "NoCredits":
      return `This workspace has no ${units.other} left. Buy more to keep going.`;
    case "NotEntitled":
      return "This is part of a plan this workspace doesn't have yet.";
    case "NotConfigured":
      return "Purchases aren't set up for this app yet, so there is nothing to buy.";
    case "Stripe":
      return "The payment service couldn't finish this. Nothing was charged; try again in a moment.";
    case "NoCustomer":
      return "Nothing was bought in this workspace yet, so there is no subscription to manage.";
    case "UnknownPrice":
      return "That option is no longer on sale. Reload the page to see what is.";
    case "NotThisInstance":
      return "That checkout belongs to another workspace, so nothing was added here.";
    case "TooMany":
      return "Too many checkouts are open for this workspace. Finish or close one, then try again.";
    case "NotLinked":
      return "This workspace has no billing yet. Update it to the latest version to buy here.";
    case "NotApproved":
    case "AwaitingApproval":
      return "Payments aren't approved for this workspace's organization yet. Try again once they are; nothing was charged.";
    case "EgressOff":
      return "Your organization turned off requests outside the workspace, so payments can't be reached.";
    case "Forbidden":
      return "Only the workspace's owner and members can buy for it.";
    default:
      return "Billing couldn't finish this. Try again in a moment.";
  }
}

/** Any thrown error as a {@link BillingError}: a billing refusal by its code, anything else (offline, signed out) generic. */
export function billingErrorOf(e: unknown, units: UnitNames = DEFAULT_UNITS): BillingError {
  const code = billingCodeOf(e) ?? (isObject(e) && e.appCode === "Forbidden" ? "Forbidden" : "Failed");
  return { code, message: billingMessage(code, units) };
}
