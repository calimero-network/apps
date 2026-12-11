import { useMemo } from "react";
import { BillingNotice, PlanCard, PricingList, planNamesOf, useBilling, type Billing, type CheckoutReturn } from "@calimero-apps/billing";
import "@calimero-apps/billing/billing.css";
import { BILLING_HASH, CALLS, CALL_UNITS, billing, type BillingClient } from "./lib/billing";
import { Icon } from "./ui";
import "./billing.css";

/** In the price list, under the heading "Buy calls": calls. */
const SHORT_UNITS = { one: "call", other: "calls" };
/** Sylence sells its one-time products as packs of calls. */
const PRICE_LABELS = { oneTime: "Packs" };

/** What a return from the payment page says. */
function ReturnBanner({ returned, billing: b }: { returned: CheckoutReturn; billing: Billing }) {
  if (returned.kind === "confirming") {
    return (
      <div className="billing-return" role="status" aria-busy="true" data-testid="billing-return">
        <span className="btn-spinner" aria-hidden="true" />
        <p>Confirming your payment…</p>
      </div>
    );
  }
  const dismiss = (
    <button type="button" className="icon-btn" aria-label="Dismiss" onClick={b.dismissReturn}>
      <Icon name="x" size={14} />
    </button>
  );
  if (returned.kind === "error") {
    return (
      <div data-testid="billing-return">
        <BillingNotice error={returned.error} action={dismiss} />
      </div>
    );
  }
  const view = {
    success: {
      icon: "check" as const,
      title: "Payment received",
      text: "Your Cloud AI calls are ready. They belong to this workspace, for everyone in it.",
    },
    pending: {
      icon: "info" as const,
      title: "Payment processing",
      text: "Your calls appear here as soon as the payment clears. This usually takes a minute.",
    },
    cancelled: { icon: "info" as const, title: "Checkout cancelled", text: "Nothing was charged." },
  }[returned.kind];
  return (
    <div className={`billing-return ${returned.kind}`} role="status" data-testid="billing-return">
      <span className="billing-return-icon" aria-hidden="true">
        <Icon name={view.icon} size={16} />
      </span>
      <div className="billing-return-body">
        <p className="billing-return-title">{view.title}</p>
        <p className="billing-return-text">{view.text}</p>
      </div>
      {returned.kind === "pending" ? (
        <button type="button" className="btn small" onClick={() => void b.refresh()} disabled={b.busy === "refresh"}>
          {b.busy === "refresh" ? "Checking…" : "Check again"}
        </button>
      ) : (
        dismiss
      )}
    </div>
  );
}

/**
 * Billing: the open workspace's Cloud AI calls and plan, what is for sale, buying (the
 * payment page, then back here), managing a subscription, and how a return went. Calls
 * belong to the workspace. Until the developer sets billing up, nothing is sold or
 * locked, and only the workspace's owner sees a line saying so.
 */
export function BillingPage({
  workspaceName,
  onBack,
  client = billing(),
}: {
  /** `null` when no workspace is open. */
  workspaceName: string | null;
  onBack?: () => void;
  client?: BillingClient | null;
}) {
  const api = workspaceName === null ? null : (client?.api ?? null);
  const b = useBilling(api, { units: CALL_UNITS, returnHash: BILLING_HASH });
  const status = b.status;
  const where = workspaceName ? workspaceName : "this workspace";
  const canBuy = status?.canBuy === true;
  const canManage = status?.canManage === true;
  const ready = useMemo(() => !b.loading && !b.loadError && status !== null, [b.loading, b.loadError, status]);
  // Plans read as the developer's catalog names them.
  const planNames = useMemo(() => planNamesOf(b.catalog), [b.catalog]);

  return (
    <div className="profile-page billing-page" data-testid="billing-page">
      {onBack && (
        <button type="button" className="btn ghost back" onClick={onBack}>
          <Icon name="left" /> {workspaceName ? `Back to ${workspaceName}` : "Back"}
        </button>
      )}
      <header className="page-head">
        <div>
          <h1>Billing</h1>
          <p className="dim">
            {workspaceName === null ? "Billing belongs to a workspace." : `Cloud AI calls for ${where}, shared by everyone in it.`}
          </p>
        </div>
      </header>

      {client?.mock && (
        <p className="plan-preview" role="note">
          Preview: buying here adds pretend calls and charges nothing.
        </p>
      )}

      {workspaceName === null && (
        <section className="card">
          <p className="dim">Open a workspace to see its Cloud AI calls and buy more.</p>
        </section>
      )}

      {b.returned && <ReturnBanner returned={b.returned} billing={b} />}

      {b.loadError && (
        <BillingNotice
          error={b.loadError}
          action={
            <button type="button" className="btn small" onClick={b.reload}>
              Try again
            </button>
          }
        />
      )}

      {api && b.loading && !status && (
        <section className="billing-section" aria-label="Loading billing">
          <PlanCard account={null} balance={CALLS} units={CALL_UNITS} />
        </section>
      )}

      {ready && status && !status.linked && (
        <section className="card billing-quiet" data-testid="billing-not-linked">
          <p className="dim small">
            {status.owner
              ? "This workspace was created before billing. Update it to the latest Sylence to buy Cloud AI calls here."
              : "Cloud AI calls can't be bought in this workspace yet."}
          </p>
        </section>
      )}

      {ready && status?.linked && !b.configured && status.owner && (
        <p className="billing-quiet-line dim small" data-testid="billing-not-configured">
          <Icon name="info" size={14} /> Purchases aren&apos;t set up for Sylence yet, so Cloud AI isn&apos;t charged and nothing is locked.
        </p>
      )}

      {ready && b.configured && status?.account && (
        <>
          <section className="billing-section" aria-labelledby="billing-plan">
            <h2 id="billing-plan" className="billing-h2">
              Your calls
            </h2>
            <PlanCard
              account={status.account}
              balance={CALLS}
              units={CALL_UNITS}
              owner={where}
              planNames={planNames}
              fallbackTitle="Cloud AI calls"
              onManage={canManage ? () => void b.manage() : undefined}
              canManage={canManage}
              managing={b.busy === "portal"}
            />
          </section>

          {b.actionError && <BillingNotice error={b.actionError} />}

          <section className="billing-section" aria-labelledby="billing-buy">
            <h2 id="billing-buy" className="billing-h2">
              Buy calls
            </h2>
            <p className="dim small billing-lead">
              Local models are free. Cloud AI uses one call per meeting, review or comparison. Re-running on the same content is free.
            </p>
            <PricingList catalog={b.catalog} onBuy={(id) => void b.buy(id)} busy={b.busy} canBuy={canBuy} units={SHORT_UNITS} labels={PRICE_LABELS} />
            {!canBuy && <p className="dim small">Only the workspace&apos;s owner and members can buy calls for it.</p>}
          </section>

          <section className="card billing-free">
            <span className="plan-card-icon" aria-hidden="true">
              <Icon name="monitor" size={16} />
            </span>
            <div>
              <p className="billing-free-title">Local models stay free</p>
              <p className="dim small">
                Speech, notes and insights with models on this computer never use a call, with or without calls left.
              </p>
            </div>
          </section>

          <p className="dim small plan-terms">
            Payments are handled by our payment provider; Sylence never sees your card. Purchases are final: see the{" "}
            <a href="#/refunds">refund policy</a>.
          </p>
        </>
      )}
    </div>
  );
}
