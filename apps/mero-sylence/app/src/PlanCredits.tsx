import { useCallback, useEffect, useRef, useState } from "react";
import { CREDITS_HASH, TYPICAL_RUN, billing, dollars, runCredits, runsPerPack, type Balance, type BillingClient, type Pack } from "./lib/billing";
import { Icon } from "./ui";
import "./billing.css";

/** The link an "Out of Cloud AI credits" callout offers: the Profile page's Plan & credits. */
export function BuyCreditsLink() {
  return (
    <a className="btn small buy-credits-link" href={CREDITS_HASH}>
      <Icon name="sparkle" size={12} /> Buy credits
    </a>
  );
}

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const count = (n: number) => n.toLocaleString("en-US");

/**
 * Plan & credits, on the Profile page: the plan (Free, or Cloud AI while there are
 * credits), the balance, recent spend, and the packs to buy. Shown only with Cloud AI
 * credits on (`VITE_SYLENCE_BILLING`).
 */
export function PlanCredits({ client = billing() }: { client?: BillingClient | null }) {
  const [balance, setBalance] = useState<Balance | null>(null);
  const [packs, setPacks] = useState<Pack[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [buying, setBuying] = useState<string | null>(null);
  const ref = useRef<HTMLElement | null>(null);

  const load = useCallback(() => {
    if (!client) return;
    setError(null);
    void Promise.all([client.balance(), client.packs()])
      .then(([b, p]) => {
        setBalance(b);
        setPacks(p);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [client]);
  useEffect(load, [load]);

  // A "Buy credits" link lands here.
  useEffect(() => {
    if (window.location.hash === CREDITS_HASH) ref.current?.scrollIntoView?.({ block: "start" });
  }, []);

  if (!client) return null;

  const buy = async (pack: Pack) => {
    setBuying(pack.id);
    setError(null);
    try {
      const url = await client.checkout(pack);
      if (url.startsWith("#")) {
        // The preview's checkout: the credits are added at once.
        load();
      } else {
        window.location.assign(url);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBuying(null);
    }
  };

  const perRun = runCredits(TYPICAL_RUN);
  const cloud = balance?.plan === "cloud";
  return (
    <section ref={ref} id="credits" className="card plan-credits" data-testid="plan-credits" aria-labelledby="plan-credits-title">
      <h2 id="plan-credits-title">Plan &amp; credits</h2>
      {client.mock && (
        <p className="plan-preview" role="note">
          Preview: buying here adds pretend credits and charges nothing.
        </p>
      )}
      <dl className="facts">
        <div>
          <dt>Plan</dt>
          <dd data-testid="plan-name">
            {balance === null ? (
              <span className="dim">Checking…</span>
            ) : cloud ? (
              <>
                <Icon name="sparkle" size={14} /> Cloud AI
              </>
            ) : (
              <>
                <Icon name="monitor" size={14} /> Free
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Cloud AI credits</dt>
          <dd data-testid="plan-balance">
            {balance === null ? (
              <span className="dim">…</span>
            ) : (
              <>
                <strong>{count(balance.credits)}</strong>
                <span className="dim"> · about {count(Math.floor(balance.credits / perRun))} one-hour meetings</span>
              </>
            )}
          </dd>
        </div>
      </dl>
      <p className="dim plan-explain">
        {cloud
          ? "Summaries, key points, action items and people notes can be written by Cloud AI. Each run spends credits; the local models stay free."
          : "Everything runs free with local models on this laptop. Buy credits to have Cloud AI write the notes instead: nothing to download, no subscription."}
      </p>

      <h3 className="plan-sub">Buy credits</h3>
      <ul className="plan-packs">
        {packs.map((p) => (
          <li key={p.id}>
            <span className="plan-pack-price">{dollars(p.priceCents)}</span>
            <span className="plan-pack-meta">
              <strong>{count(p.credits)} credits</strong>
              <span className="dim">about {count(runsPerPack(p))} one-hour meetings</span>
            </span>
            <button
              type="button"
              className="btn small primary"
              disabled={buying !== null}
              onClick={() => void buy(p)}
              aria-label={`Buy ${count(p.credits)} credits for ${dollars(p.priceCents)}`}
            >
              {buying === p.id ? "Opening…" : "Buy"}
            </button>
          </li>
        ))}
      </ul>
      <p className="dim small plan-terms">
        A run costs {runCredits({ minutes: 30, people: 4 })} credits up to 30 minutes, {perRun} up to an hour, {runCredits({ minutes: 90, people: 4 })} for
        longer, plus 1 for each person past six. Credits never expire, and a run that fails is refunded.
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
                <span className="stored-name">{a.note || (a.kind === "run" ? "Cloud AI run" : a.kind === "refund" ? "Refund" : "Credits")}</span>
                <span className="dim">{when(a.at)}</span>
                <span className={`stored-size plan-amount${a.credits > 0 ? " plus" : ""}`}>
                  {a.credits > 0 ? "+" : "−"}
                  {count(Math.abs(a.credits))}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
