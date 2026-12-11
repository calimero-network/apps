import type { BillingStatus, CatalogProduct, CheckoutResult, ConfirmResult, PortalResult, RefreshResult } from "./types";

/**
 * What a page asks of a workspace's billing. Two ways to reach it:
 *
 * - {@link memberApi}: the workspace's Billing member itself (`client.apps.view`/`call` on
 *   its app id, which {@link findBillingMember} reads from the app's links). Only a session
 *   that reaches the member: a session opened on an app's own frontend reaches that app's
 *   package alone, and the member is another package's instance.
 * - An app's own pass-through methods (Sylence's `billingStatus`, `billingCheckout`, ...),
 *   for a page served from the app's frontend: the app calls the member as itself.
 */
export interface BillingApi {
  status(): Promise<BillingStatus>;
  catalog(): Promise<CatalogProduct[]>;
  checkout(priceId: string, returnUrl: string): Promise<CheckoutResult>;
  confirm(sessionId: string): Promise<ConfirmResult>;
  portal(returnUrl: string): Promise<PortalResult>;
  refresh(): Promise<RefreshResult>;
}

/** The slice of mero-js's `CalimeroClient` {@link memberApi} and {@link findBillingMember} use. */
export interface AppsClient {
  apps: {
    view(args: { app: string; method: string; args?: unknown }, options?: unknown): Promise<{ result: unknown }>;
    call(args: { app: string; method: string; args?: unknown }, options?: unknown): Promise<{ result: unknown }>;
    links?(args: { app: string }): Promise<{ links: { name: string; package: string | null; app: string | null }[] }>;
  };
}

/** The Billing package, as an app's links name it. */
export const BILLING_PACKAGE = "com.calimero.billing";
/** The name an app's `uses` gives its Billing reference by convention. */
export const BILLING_LINK = "billing";

/**
 * The app id of the Billing member linked to app instance `app` (its link named
 * {@link BILLING_LINK}, or any link to {@link BILLING_PACKAGE}); `null` when it has none.
 */
export async function findBillingMember(client: AppsClient, app: string): Promise<string | null> {
  if (!client.apps.links) return null;
  const { links } = await client.apps.links({ app });
  const link = links.find((l) => l.name === BILLING_LINK && l.app) ?? links.find((l) => l.package === BILLING_PACKAGE && l.app);
  return link?.app ?? null;
}

/** The Billing member `billingApp` itself, for a session that reaches it. */
export function memberApi(client: AppsClient, billingApp: string): BillingApi {
  const view = async <T>(method: string, args: unknown = {}) => (await client.apps.view({ app: billingApp, method, args })).result as T;
  const call = async <T>(method: string, args: unknown = {}) => (await client.apps.call({ app: billingApp, method, args })).result as T;
  return {
    status: async () => ({ linked: true, account: await view("account"), trialUnits: 0, canBuy: true, owner: false }),
    catalog: () => view("catalog"),
    checkout: (priceId, returnUrl) => call("checkout", { priceId, returnUrl }),
    confirm: (sessionId) => call("confirm", { sessionId }),
    portal: (returnUrl) => call("portal", { returnUrl }),
    refresh: () => call("refresh"),
  };
}
