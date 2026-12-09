import { useCallback, useEffect, useRef, useState } from "react";
import { CALLS_PER_PACK, CREDITS_HASH, PACK_PRICE_CENTS, billing, dollars, type Balance, type BillingClient, type Pack } from "./lib/billing";
import { CLOUD_AI_READY } from "./lib/analyzeWith";
import { Icon } from "./ui";
import "./billing.css";

/** The link an "Out of Cloud AI calls" callout offers: the Profile page's Plan. */
export function BuyCreditsLink() {
  if (!CLOUD_AI_READY) return null;
  return (
    <a className="btn small buy-credits-link" href={CREDITS_HASH}>
      <Icon name="sparkle" size={12} /> Buy {CALLS_PER_PACK} calls
    </a>
  );
}

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const calls = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "call" : "calls"}`;

/**
 * Plan, on the Profile page: the two plans side by side (Free, and Cloud AI while there
 * are calls left), which one this account is on, the calls left, buying 10 more, and
 * recent use. Shown only with billing on (`VITE_SYLENCE_BILLING`).
 */
export function PlanCredits({ client = billing() }: { client?: BillingClient | null }) {
  if (!client) return null;
  // Nothing to buy while Cloud AI is coming soon.
  if (!CLOUD_AI_READY) return <PlanSoon />;
  return <PlanBalance client={client} />;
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

function PlanBalance({ client }: { client: BillingClient }) {
  const [balance, setBalance] = useState<Balance | null>(null);
  const [packs, setPacks] = useState<Pack[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [buying, setBuying] = useState(false);
  const ref = useRef<HTMLElement | null>(null);

  const load = useCallback(() => {
    setError(null);
    void Promise.all([client.balance(), client.packs()])
      .then(([b, p]) => {
        setBalance(b);
        setPacks(p);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [client]);
  useEffect(load, [load]);

  // A "Buy calls" link lands here.
  useEffect(() => {
    if (window.location.hash === CREDITS_HASH) ref.current?.scrollIntoView?.({ block: "start" });
  }, []);

  const pack: Pack = packs[0] ?? { id: "calls-10", priceCents: PACK_PRICE_CENTS, credits: CALLS_PER_PACK };
  const buy = async () => {
    setBuying(true);
    setError(null);
    try {
      const url = await client.checkout(pack);
      if (url.startsWith("#")) {
        // The preview's checkout: the calls are added at once.
        load();
      } else {
        window.location.assign(url);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBuying(false);
    }
  };

  const cloud = balance?.plan === "cloud";
  const left = balance?.credits ?? 0;
  return (
    <section ref={ref} id="credits" className="card plan-credits" data-testid="plan-credits" aria-labelledby="plan-credits-title">
      <div className="plan-head">
        <h2 id="plan-credits-title">Plan</h2>
        <span className="dim small" data-testid="plan-name">
          {balance === null ? "Checking…" : cloud ? "You're on Cloud AI" : "You're on Free"}
        </span>
      </div>
      {client.mock && (
        <p className="plan-preview" role="note">
          Preview: buying here adds pretend calls and charges nothing.
        </p>
      )}

      <div className="plan-cards">
        <article className={`plan-card${balance && !cloud ? " current" : ""}`} aria-labelledby="plan-free">
          <header>
            <span className="plan-card-icon" aria-hidden="true">
              <Icon name="monitor" size={16} />
            </span>
            <h3 id="plan-free">Free</h3>
            {balance && !cloud && <span className="plan-badge">Current</span>}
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

        <article className={`plan-card cloud${cloud ? " current" : ""}`} aria-labelledby="plan-cloud">
          <header>
            <span className="plan-card-icon" aria-hidden="true">
              <Icon name="sparkle" size={16} />
            </span>
            <h3 id="plan-cloud">Cloud AI</h3>
            {cloud && <span className="plan-badge">Current</span>}
          </header>
          <p className="plan-card-price">
            <strong>{dollars(pack.priceCents)}</strong> <span className="dim">for {calls(pack.credits)}</span>
          </p>
          <ul className="plan-list">
            <li>Transcribed, saved and analyzed in the cloud</li>
            <li>Nothing to download, on any laptop or desktop</li>
            <li>Paid once, never renews</li>
          </ul>
          <div className="plan-left" data-testid="plan-balance">
            <span className="dim small">Calls left</span>
            <strong>{balance === null ? "…" : left.toLocaleString("en-US")}</strong>
          </div>
          <button
            type="button"
            className="btn primary plan-buy"
            disabled={buying || balance === null}
            onClick={() => void buy()}
            aria-label={`Buy ${calls(pack.credits)} for ${dollars(pack.priceCents)}`}
          >
            {buying ? "Opening…" : `Buy ${calls(pack.credits)} · ${dollars(pack.priceCents)}`}
          </button>
        </article>
      </div>

      <p className="dim small plan-terms">
        When the calls run out, Cloud AI stops until you buy more; the free local models keep working. Running Cloud AI
        again on a call that already used one is free. Purchases are final: see the{" "}
        <a href="#/refunds">refund policy</a> and <a href="#/cloud-ai">what Cloud AI unlocks</a>.
      </p>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}

      {balance && balance.recent.length > 0 && (
        <>
          <h3 className="plan-sub">Recent</h3>
          <ul className="stored-list plan-recent" data-testid="plan-recent">
            {balance.recent.slice(0, 6).map((a) => (
              <li key={a.id}>
                <span className="stored-name">{a.note || (a.kind === "run" ? "Cloud AI call" : a.kind === "refund" ? "Refund" : "Calls")}</span>
                <span className="dim">{when(a.at)}</span>
                <span className={`stored-size plan-amount${a.credits > 0 ? " plus" : ""}`}>
                  {a.credits > 0 ? "+" : "−"}
                  {Math.abs(a.credits).toLocaleString("en-US")}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
