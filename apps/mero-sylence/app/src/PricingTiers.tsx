import type { ReactNode } from "react";
import { BILLING_ENABLED, CALLS_PER_PACK, CREDITS_HASH, PACK_PRICE_CENTS, dollars } from "./lib/billing";
import "./tiers.css";

function Check() {
  return (
    <svg className="tier-check" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.5 8.5 3 3 6-6.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface Tier {
  id: "free" | "cloud";
  name: string;
  pitch: string;
  price: string;
  unit: string;
  note: string;
  features: string[];
  recommended?: boolean;
}

const TIERS: Tier[] = [
  {
    id: "free",
    name: "Free",
    pitch: "Everything on your own computer.",
    price: "$0",
    unit: "forever",
    note: "No card needed",
    features: [
      "Unlimited calls",
      "Transcripts made on your computer",
      "Summaries, action items and people insights",
      "Models download once, then work offline",
      "Nothing leaves your computer and workspace",
    ],
  },
  {
    id: "cloud",
    name: "Cloud AI",
    pitch: "Nothing to download. Any laptop or desktop.",
    price: dollars(PACK_PRICE_CENTS),
    unit: `per ${CALLS_PER_PACK} calls`,
    note: "Paid once, never renews",
    recommended: true,
    features: [
      "Everything in Free",
      "Calls transcribed, saved and analyzed in the cloud",
      "Fast on any laptop or desktop, old or new",
      "Analyze a call again at no extra cost",
      `Buy ${CALLS_PER_PACK} more whenever you need them`,
    ],
  },
];

/**
 * Free and Cloud AI as tier cards (name, price, the button, then what's included), and how
 * payments are taken. On the landing and on the pricing page.
 */
export function PricingTiers({ onStart, startLabel = "Start free" }: { onStart?: () => void; startLabel?: string }) {
  const cta = (t: Tier): ReactNode => {
    if (t.id === "free") {
      return onStart ? (
        <button type="button" className="tier-cta" onClick={onStart}>
          {startLabel}
        </button>
      ) : (
        <a className="tier-cta" href="#/">
          {startLabel}
        </a>
      );
    }
    return BILLING_ENABLED ? (
      <a className="tier-cta primary" href={CREDITS_HASH}>
        Get {CALLS_PER_PACK} calls
      </a>
    ) : (
      <button type="button" className="tier-cta primary" disabled>
        Coming soon
      </button>
    );
  };
  return (
    <div className="tiers-wrap">
      <div className="tiers" role="list">
        {TIERS.map((t) => (
          <article
            key={t.id}
            role="listitem"
            className={`tier${t.recommended ? " recommended" : ""}`}
            aria-labelledby={`tier-${t.id}`}
            data-testid={`tier-${t.id}`}
          >
            <header className="tier-head">
              <h3 id={`tier-${t.id}`}>{t.name}</h3>
              {t.recommended && <span className="tier-badge">Recommended</span>}
            </header>
            <p className="tier-pitch">{t.pitch}</p>
            <p className="tier-price">
              <strong>{t.price}</strong>
              <span>{t.unit}</span>
            </p>
            {cta(t)}
            <p className="tier-note">{t.note}</p>
            <ul className="tier-features" aria-label={`${t.name} includes`}>
              {t.features.map((f) => (
                <li key={f}>
                  <Check />
                  <span>{f}</span>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
      <Payments />
    </div>
  );
}

const CARDS = ["Visa", "Mastercard", "American Express", "Discover", "Apple Pay", "Google Pay"];
const SOON = ["USDC", "Bitcoin", "Ethereum"];

function Lock() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** How payments are taken: Stripe and the cards it accepts; crypto coming soon. */
export function Payments() {
  return (
    <div className="payments" data-testid="payments">
      <p className="payments-lead">
        <Lock /> Secure payments by <strong>Stripe</strong>
      </p>
      <ul className="pay-marks" aria-label="Accepted payment methods">
        {CARDS.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <ul className="pay-marks soon" aria-label="Coming soon">
        {SOON.map((c) => (
          <li key={c}>{c}</li>
        ))}
        <li className="pay-soon-label">Coming soon</li>
      </ul>
    </div>
  );
}
