import { useEffect, useState } from "react";
import { unitsLabel } from "@calimero-apps/billing";
import { BILLING_HASH, CALL_UNITS, billing, type Balance, type BillingClient } from "./lib/billing";
import { CLOUD_AI_READY } from "./lib/analyzeWith";
import { Icon } from "./ui";
import "./billing.css";

/** The link an "Out of Cloud AI calls" callout offers: the Billing page. */
export function BuyCreditsLink() {
  if (!CLOUD_AI_READY) return null;
  return (
    <a className="btn small buy-credits-link" href={BILLING_HASH}>
      <Icon name="card" size={12} /> Buy calls
    </a>
  );
}

const calls = (n: number) => unitsLabel(n, CALL_UNITS, "en-US");

/**
 * Plan, on the Profile page: the workspace's Cloud AI calls in one line and the way to the
 * Billing page. Shown only with billing on (`VITE_SYLENCE_BILLING`).
 */
export function PlanCredits({ client = billing(), hasWorkspace = true }: { client?: BillingClient | null; hasWorkspace?: boolean }) {
  if (!client) return null;
  // Nothing to buy while Cloud AI is coming soon.
  if (!CLOUD_AI_READY) return <PlanSoon />;
  return <PlanSummary client={client} hasWorkspace={hasWorkspace} />;
}

/** The workspace's calls in a line, and Billing. */
function PlanSummary({ client, hasWorkspace }: { client: BillingClient; hasWorkspace: boolean }) {
  const [balance, setBalance] = useState<Balance | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!hasWorkspace) return;
    let live = true;
    client.balance().then(
      (b) => live && setBalance(b),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [client, hasWorkspace]);
  const line = !hasWorkspace
    ? "Open a workspace to see its Cloud AI calls."
    : failed
      ? "Billing couldn't be read right now."
      : balance === null
        ? "Checking…"
        : !balance.configured
          ? "Local models are free and unlimited."
          : `${calls(balance.credits)} left in this workspace.`;
  return (
    <section id="credits" className="card plan-credits plan-summary" data-testid="plan-credits" aria-labelledby="plan-credits-title">
      <div className="plan-head">
        <h2 id="plan-credits-title">Billing</h2>
        {hasWorkspace && (
          <a className="btn small" href={BILLING_HASH} data-testid="open-billing">
            <Icon name="card" size={14} /> Open billing
          </a>
        )}
      </div>
      <p className="dim small" data-testid="plan-balance">
        {line}
      </p>
    </section>
  );
}

/** Plan while Cloud AI is coming soon: Free, and Cloud AI with nothing to buy yet. */
function PlanSoon() {
  return (
    <section id="credits" className="card plan-credits" data-testid="plan-credits" aria-labelledby="plan-credits-title">
      <div className="plan-head">
        <h2 id="plan-credits-title">Plan</h2>
        <span className="dim small" data-testid="plan-name">
          You&apos;re on Free
        </span>
      </div>
      <div className="plan-cards">
        <article className="plan-card current" aria-labelledby="plan-free">
          <header>
            <span className="plan-card-icon" aria-hidden="true">
              <Icon name="monitor" size={16} />
            </span>
            <h3 id="plan-free">Free</h3>
            <span className="plan-badge">Current</span>
          </header>
          <p className="plan-card-price">
            <strong>$0</strong> <span className="dim">always</span>
          </p>
          <ul className="plan-list">
            <li>Models download once and run on this computer</li>
            <li>Unlimited calls</li>
            <li>Nothing leaves this computer and your workspace</li>
          </ul>
        </article>
        <article className="plan-card cloud" aria-labelledby="plan-cloud" data-testid="plan-cloud-soon">
          <header>
            <span className="plan-card-icon" aria-hidden="true">
              <Icon name="sparkle" size={16} />
            </span>
            <h3 id="plan-cloud">Cloud AI</h3>
            <span className="soon-tag">Coming soon</span>
          </header>
          <ul className="plan-list">
            <li>Transcribed, saved and analyzed in the cloud</li>
            <li>Nothing to download, on any laptop or desktop</li>
          </ul>
          <button type="button" className="btn primary plan-buy" disabled title="Cloud AI is coming soon">
            Coming soon
          </button>
        </article>
      </div>
    </section>
  );
}

