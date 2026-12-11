/**
 * The workspace's Cloud AI calls, for Settings.
 *
 * Behind the build-time flag `VITE_SYLENCE_BILLING` (off by default), as in the web
 * app (app/src/lib/billing.ts): with it off nothing here is shown and Cloud AI works
 * as before. The calls are the workspace's, kept by its Billing member; the extension
 * reads them through Sylence's `billingStatus` (the background asks, with the session).
 * Calls are bought on the web app's Billing page (`#/billing`), which the extension opens.
 * Until the developer has set billing up (`configured`), nothing is charged or locked.
 */
import type { BillingStatus } from "../generated/client";

const env = import.meta.env as Record<string, string | undefined>;

/** Whether the build turned flag `name` on: 1, true, on or yes (as the web app's `buildFlag`). */
export function buildFlag(name: string, e: Record<string, string | undefined> = env): boolean {
  return /^(1|true|on|yes)$/i.test(String(e[name] ?? "").trim());
}

/** Whether this build has billing on. */
export const BILLING_ENABLED = buildFlag("VITE_SYLENCE_BILLING");

/** The balance Cloud AI calls are kept on (Sylence's `billing::CALLS`, as the web app's `CALLS`). */
export const CALLS = "calls";

/** `n` Cloud AI calls in words: "1 Cloud AI call", "1,250 Cloud AI calls" (as the web app's `CALL_UNITS`). */
export function callsLabel(n: number): string {
  return `${n.toLocaleString("en-US")} Cloud AI ${n === 1 ? "call" : "calls"}`;
}

export type Plan = "free" | "cloud";

export interface AccountPlan {
  plan: Plan;
  /** Calls left, the trial still to come included. */
  credits: number;
  /** Whether billing is set up: until then nothing is charged or locked. */
  configured: boolean;
}

/** The plan a workspace's billing makes. */
export function planOf(status: Pick<BillingStatus, "linked" | "account" | "trialCalls">): AccountPlan {
  const configured = status.linked && status.account?.configured === true;
  const bought = Math.max(0, Math.floor(Number(status.account?.balances?.[CALLS] ?? 0)) || 0);
  const credits = bought + (configured ? status.trialCalls : 0);
  return { plan: configured && credits > 0 ? "cloud" : "free", credits, configured };
}

/** The workspace's plan, through the background (`billingStatus`). */
export async function accountPlan(_auth: unknown, ask: (req: { type: "billingStatus" }) => Promise<BillingStatus>): Promise<AccountPlan> {
  return planOf(await ask({ type: "billingStatus" }));
}
