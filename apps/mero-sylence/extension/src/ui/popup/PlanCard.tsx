import { useEffect, useState } from "react";
import type { AccountPlan } from "../../lib/billing";
import type { AuthState } from "../../lib/messages";
import { ExternalIcon } from "../icons";
import { ask } from "../rpc";

/** The account's plan, read once per signed-in account; `null` while reading or when it can't be read. */
export function useAccountPlan(
  auth: AuthState | null,
  on: boolean,
  load: (auth: AuthState) => Promise<AccountPlan>,
): { plan: AccountPlan | null; error: string | null } {
  const [plan, setPlan] = useState<AccountPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const account = auth?.accountId ?? null;
  useEffect(() => {
    if (!on || !auth) return;
    let live = true;
    setPlan(null);
    setError(null);
    load(auth)
      .then((p) => live && setPlan(p))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
    // Read again for another account only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, account, load]);
  return { plan, error };
}

/** Plan in Settings: Free or Cloud AI, the calls left, and Buy calls (the web app's page). */
export function PlanCard({ plan, error, canOpen }: { plan: AccountPlan | null; error: string | null; canOpen: boolean }) {
  return (
    <section className="stack" aria-labelledby="plan-title" style={{ gap: 8 }}>
      <div className="section-head">
        <h2 id="plan-title" className="label">
          Plan
        </h2>
      </div>
      <div className="list" data-testid="plan-card">
        <div className="row" style={{ cursor: "default" }}>
          <span className="grow">
            <span className="name" data-testid="plan-name">
              {plan ? (plan.plan === "cloud" ? "Cloud AI" : "Free") : error ? "Plan unavailable" : "Checking…"}
              {plan?.mock && <span className="tag">Preview</span>}
            </span>
            <span className="meta" data-testid="plan-balance">
              {plan
                ? plan.credits > 0
                  ? `${plan.credits.toLocaleString("en-US")} Cloud AI ${plan.credits === 1 ? "call" : "calls"} left`
                  : "Local models on this computer, free and unlimited."
                : (error ?? "Reading your plan…")}
            </span>
          </span>
          {canOpen && (
            <button type="button" className="btn sm" onClick={() => void ask({ type: "openWebApp", action: "credits" }).catch(() => undefined)}>
              Buy calls <ExternalIcon size={12} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
