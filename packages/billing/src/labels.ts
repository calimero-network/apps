/**
 * Every word the billing components show, in one place, neutral for any app. An app passes
 * its own (`labels`, `Partial<BillingLabels>`) to name its plans, units and owner its way;
 * what it leaves out stays as here. Units come from {@link UnitNames}, refusals from
 * `billingMessage`.
 */
export interface BillingLabels {
  buy: string;
  subscribe: string;
  /** The buy button while the checkout opens. */
  openingCheckout: string;
  /** The manage button while the customer portal opens. */
  openingPortal: string;
  manage: string;
  updatePayment: string;
  paymentFailed: string;
  /** The heading of products paid once, and of those that renew. */
  oneTime: string;
  recurring: string;
  paidOnce: string;
  nothingForSale: string;
  /** The plan card's heading when the workspace has no plan. */
  noPlanTitle: string;
  /** Who the units belong to, when the app names nobody. */
  owner: string;
  left: string;
  renews: string;
  ends: string;
  planEnded: string;
  /** "Includes 2 credits free to start. They belong to this workspace." */
  trialNote: (free: string, owner: string) => string;
  /** "They belong to this workspace, shared by everyone in it." */
  ownerNote: (owner: string) => string;
  /** An entitlement's standing, by status. */
  status: {
    active: string;
    trialing: string;
    paymentDue: string;
    lapsed: string;
    ended: string;
  };
}

export const DEFAULT_LABELS: BillingLabels = {
  buy: "Buy",
  subscribe: "Subscribe",
  openingCheckout: "Opening checkout…",
  openingPortal: "Opening…",
  manage: "Manage billing",
  updatePayment: "Update payment",
  paymentFailed: "The last payment didn't go through. Update the payment method to keep the plan.",
  oneTime: "One-time",
  recurring: "Plans",
  paidOnce: "Paid once",
  nothingForSale: "Nothing is for sale yet.",
  noPlanTitle: "Pay as you go",
  owner: "this workspace",
  left: "left",
  renews: "Renews",
  ends: "Ends",
  planEnded: "Your plan has ended. Choose one below to start again.",
  trialNote: (free, owner) => `Includes ${free} free to start. They belong to ${owner}.`,
  ownerNote: (owner) => `They belong to ${owner}, shared by everyone in it.`,
  status: {
    active: "Active",
    trialing: "Trial",
    paymentDue: "Payment due",
    lapsed: "Renewal not confirmed",
    ended: "Ended",
  },
};

/** {@link DEFAULT_LABELS} with an app's own on top. */
export function labelsWith(over: Partial<BillingLabels> = {}): BillingLabels {
  return { ...DEFAULT_LABELS, ...over, status: { ...DEFAULT_LABELS.status, ...over.status } };
}
