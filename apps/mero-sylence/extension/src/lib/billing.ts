/**
 * The account's plan and Cloud AI credits, for Settings.
 *
 * Behind the build-time flag `VITE_SYLENCE_BILLING` (off by default), as in the web
 * app (app/src/lib/billing.ts): with it off nothing here is shown and Cloud AI works
 * as before. The balance comes from Calimero Cloud's app billing API
 * (`VITE_SYLENCE_BILLING_API`, contract in apps/mero-sylence/PRICING.md), asked with
 * the signed-in session. Credits are bought on the web app's Plan & credits page
 * (`#/credits`), which the extension opens.
 *
 * Until that API exists, a build with the flag and no API URL shows the preview
 * (MOCK) answer: Free, no credits. The web app's preview balance lives in that page's
 * storage, which the extension can't read.
 */
import type { AuthState } from "./messages";

const env = import.meta.env as Record<string, string | undefined>;

/** Whether this build has billing on. */
export function billingFlag(e: Record<string, string | undefined> = env): boolean {
  return /^(1|true|on|yes)$/i.test(String(e.VITE_SYLENCE_BILLING ?? "").trim());
}

export const BILLING_ENABLED = billingFlag();

/** The billing API's base URL, or "" for the preview (mock). */
export const BILLING_API = String(env.VITE_SYLENCE_BILLING_API ?? "").trim().replace(/\/+$/, "");

export type Plan = "free" | "cloud";

export interface AccountPlan {
  plan: Plan;
  credits: number;
  /** The preview answer: no billing API in this build. */
  mock: boolean;
}

/** MOCK: what the preview says before the billing API exists. */
export const PREVIEW_PLAN: AccountPlan = { plan: "free", credits: 0, mock: true };

/** The account's plan and credits: from the API with the session's token, else the preview. */
export async function accountPlan(
  auth: Pick<AuthState, "session" | "nodeUrl">,
  { api = BILLING_API, fetcher = (...a: Parameters<typeof fetch>) => fetch(...a) }: { api?: string; fetcher?: typeof fetch } = {},
): Promise<AccountPlan> {
  if (!api) return PREVIEW_PLAN;
  const res = await fetcher(`${api}/balance`, {
    headers: { Authorization: `Bearer ${auth.session.sessionToken}`, "X-Calimero-Node": auth.nodeUrl, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`The billing service answered ${res.status}.`);
  const body = (await res.json()) as { credits?: unknown };
  const credits = Number.isFinite(Number(body.credits)) ? Math.max(0, Math.floor(Number(body.credits))) : 0;
  return { plan: credits > 0 ? "cloud" : "free", credits, mock: false };
}
