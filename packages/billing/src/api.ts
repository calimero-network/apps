import type { BillingStatus, CatalogProduct, CheckoutResult, ConfirmResult, PortalResult, RefreshResult } from "./types";

/**
 * What a page asks of a workspace's billing: an app's own pass-through methods (Sylence's
 * `billingStatus`, `billingCheckout`, ...), since a session opened on the app's frontend
 * reaches that app alone and the app calls its Billing member as itself.
 */
export interface BillingApi {
  status(): Promise<BillingStatus>;
  catalog(): Promise<CatalogProduct[]>;
  checkout(priceId: string, returnUrl: string): Promise<CheckoutResult>;
  confirm(sessionId: string): Promise<ConfirmResult>;
  portal(returnUrl: string): Promise<PortalResult>;
  refresh(): Promise<RefreshResult>;
}
