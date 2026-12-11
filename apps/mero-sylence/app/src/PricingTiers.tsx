import { useEffect, useRef, useState, type ReactNode } from "react";
import { CLOUD_AI_READY } from "./lib/analyzeWith";
import { BILLING_ENABLED, BILLING_HASH, CALLS_PER_PACK, PACK_PRICE_CENTS, dollars } from "./lib/billing";
import { EMOTION_MODEL, WRITERS } from "./ai/insightsProtocol";
import { VOICE_MODELS } from "./ai/speechProtocol";
import { TIERS as SPEECH } from "../../extension/src/lib/tiers";
import "./tiers.css";

/** What the free plan downloads: the best speech and notes models, tone and voices. */
const FULL_MB = SPEECH.best.sizeMb + WRITERS.better.sizeMb + EMOTION_MODEL.sizeMb + VOICE_MODELS.segmentation.sizeMb + VOICE_MODELS.embedding.sizeMb;
/** The lightest set, for a computer without a strong graphics chip. */
const LIGHT_MB = SPEECH.balanced.sizeMb + WRITERS.small.sizeMb + EMOTION_MODEL.sizeMb;
const gb = (mb: number) => `${(mb / 1000).toFixed(1)} GB`;

const PRICE = dollars(PACK_PRICE_CENTS);
const PACK = `${CALLS_PER_PACK} calls`;

/** The small "Coming soon" tag Cloud AI wears until it is ready. */
const Soon = () => (CLOUD_AI_READY ? null : <span className="soon-tag">Coming soon</span>);

// ── icons ────────────────────────────────────────────────────────────────────

const PATHS = {
  download: "M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19.5h14",
  infinity: "M7.5 15.5a3.5 3.5 0 1 1 0-7c3 0 6 7 9 7a3.5 3.5 0 1 0 0-7c-3 0-6 7-9 7Z",
  mic: "M12 4a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0v-5A2.5 2.5 0 0 1 12 4Zm-6 7.5a6 6 0 0 0 12 0M12 17.5V20",
  doc: "M7 3.5h7l4 4v13H7zM14 3.5v4h4M9.5 12h6M9.5 15.5h6",
  sparkle: "M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1-5.1-1.9 5.1-1.9L12 3.5ZM18.5 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z",
  lock: "M6.5 11h11v9h-11zM9 11V8a3 3 0 0 1 6 0v3",
  cloud: "M7.5 18.5a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17.6 9.6 3.5 3.5 0 0 1 17 18.5H7.5Z",
  laptop: "M5 6h14v9H5zM3 18.5h18",
  refresh: "M19 12a7 7 0 1 1-2.05-4.95M19 4.5V8h-3.5",
  receipt: "M6.5 3.5h11v17l-2.75-1.5L12 20.5l-2.75-1.5L6.5 20.5zM9.5 8.5h5M9.5 12h5",
  plus: "M12 5v14M5 12h14",
  card: "M3.5 6.5h17v11h-17zM3.5 10h17",
  users: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-5 8.5a5 5 0 0 1 10 0M16 11a2.5 2.5 0 1 0 0-5M17.5 19.5a4.5 4.5 0 0 0-2.5-4",
  share: "M8 12.5l8-4.5M8 11.5l8 4.5M6 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm12-6a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm4.6-1.9L20 20",
  play: "M8 5.5v13l10-6.5-10-6.5Z",
} as const;
type IconName = keyof typeof PATHS;

export function TierIcon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}

// ── motion helpers ───────────────────────────────────────────────────────────

function reducedMotion() {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** `true` once the element has scrolled into view (at once without IntersectionObserver). */
function useInView<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return setSeen(true);
    const io = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting) {
          setSeen(true);
          io.disconnect();
        }
      },
      { threshold: 0.2 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, seen];
}

/** `to` counted up from 0 once `on`, over ~0.9s. */
function useCountUp(to: number, on: boolean): number {
  const [n, setN] = useState(reducedMotion() ? to : 0);
  useEffect(() => {
    if (!on || reducedMotion() || typeof requestAnimationFrame === "undefined") return setN(to);
    let raf = 0;
    const start = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / 900);
      setN(Math.round(to * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, on]);
  return n;
}

// ── tiers ────────────────────────────────────────────────────────────────────

interface Feature {
  icon: IconName;
  text: string;
}

interface Tier {
  id: "free" | "cloud";
  name: string;
  amount: number;
  unit: string;
  pitch: string;
  lead?: string;
  features: Feature[];
  popular?: boolean;
}

const TIERS: Tier[] = [
  {
    id: "free",
    name: "Free",
    amount: 0,
    unit: "forever",
    pitch: "Everything on your own computer. The place to start.",
    features: [
      { icon: "mic", text: "Record Meet, Zoom and Teams in the browser" },
      { icon: "infinity", text: "Unlimited calls" },
      { icon: "doc", text: "Transcripts made on your computer" },
      { icon: "sparkle", text: "Summaries, action items and people insights" },
      { icon: "users", text: "Interview reviews on your computer" },
      { icon: "download", text: `Models download once (${gb(FULL_MB)}), then run offline` },
      { icon: "lock", text: "Nothing leaves your computer and workspace" },
    ],
  },
  {
    id: "cloud",
    name: "Cloud AI",
    amount: PACK_PRICE_CENTS / 100,
    unit: `/ ${PACK}`,
    pitch: "Nothing to download. Fast on any laptop or desktop.",
    lead: "Everything in Free, plus:",
    popular: CLOUD_AI_READY,
    features: [
      { icon: "cloud", text: "Transcription in the cloud" },
      { icon: "sparkle", text: "Every call analyzed by Cloud AI" },
      { icon: "users", text: "Interview reviews: Cloud AI compares candidates across calls" },
      { icon: "laptop", text: "Any laptop or desktop, old or new" },
      { icon: "refresh", text: "Re-running on the same content is free" },
      { icon: "receipt", text: "Paid once, never renews" },
      { icon: "plus", text: `Buy ${CALLS_PER_PACK} more whenever you need them` },
    ],
  },
];

function Price({ tier, on }: { tier: Tier; on: boolean }) {
  const n = useCountUp(tier.amount, on);
  return (
    <p className="tier-price" aria-label={`$${tier.amount} ${tier.unit.replace("/ ", "per ")}`}>
      <strong aria-hidden="true">${n}</strong>
      <span aria-hidden="true">{tier.unit}</span>
    </p>
  );
}

/**
 * Free and Cloud AI side by side in one bordered row (name, price, what it's for, what's
 * included, the button), with the tax note under it. On the landing and the pricing page.
 */
export function PricingTiers({ onStart, startLabel = "Start free" }: { onStart?: () => void; startLabel?: string }) {
  const [ref, seen] = useInView<HTMLDivElement>();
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
    return CLOUD_AI_READY && BILLING_ENABLED ? (
      <a className="tier-cta primary" href={BILLING_HASH}>
        Get {PACK}
      </a>
    ) : (
      <button type="button" className="tier-cta primary" disabled title="Cloud AI is coming soon">
        Coming soon
      </button>
    );
  };
  return (
    <div className="tiers-wrap">
      <div ref={ref} className={`tiers${seen ? " in" : ""}`} role="list">
        {TIERS.map((t, i) => (
          <article
            key={t.id}
            role="listitem"
            className={`tier tier-${t.id}${t.popular ? " popular" : ""}`}
            style={{ transitionDelay: `${i * 120}ms` }}
            aria-labelledby={`tier-${t.id}`}
            data-testid={`tier-${t.id}`}
          >
            <header className="tier-head">
              <h3 id={`tier-${t.id}`}>{t.name}</h3>
              {t.popular && <span className="tier-badge">Popular</span>}
              {t.id === "cloud" && <Soon />}
            </header>
            <Price tier={t} on={seen} />
            <p className="tier-pitch">{t.pitch}</p>
            <div className="tier-body">
              {t.lead && <p className="tier-lead">{t.lead}</p>}
              <ul className="tier-features" aria-label={`${t.name} includes`}>
                {t.features.map((f) => (
                  <li key={f.text}>
                    <span className="tier-ico">
                      <TierIcon name={f.icon} />
                    </span>
                    <span>{f.text}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="tier-foot">{cta(t)}</div>
          </article>
        ))}
      </div>
      <TaxNote />
    </div>
  );
}

/** Prices are in USD before tax; who sells, and how tax is added. */
export function TaxNote() {
  return (
    <p className="tax-note" data-testid="tax-note">
      Prices are in US dollars and don&apos;t include VAT or other sales taxes. Sylence is sold by Calimero Limited, a
      company registered in the United Kingdom; any tax that applies is worked out from your billing address and added at
      checkout. <a href="#/terms">How tax works</a>.
    </p>
  );
}

// ── explainers ───────────────────────────────────────────────────────────────

const BARS = [0.35, 0.7, 0.5, 0.9, 0.6, 1, 0.45, 0.8, 0.55, 0.75, 0.4, 0.65];
const LINES = [
  { who: "coral", w: 78 },
  { who: "blue", w: 62 },
  { who: "coral", w: 88 },
  { who: "green", w: 54 },
];

function CloudArt() {
  return (
    <div className="art art-cloud" aria-hidden="true">
      <div className="art-wave">
        {BARS.map((h, i) => (
          <i key={i} style={{ height: `${h * 100}%`, animationDelay: `${i * 90}ms` }} />
        ))}
      </div>
      <div className="art-flow">
        <span />
        <span />
        <span />
      </div>
      <div className="art-lines">
        {LINES.map((l, i) => (
          <div key={i} style={{ animationDelay: `${i * 450}ms` }}>
            <b className={l.who} />
            <i style={{ width: `${l.w}%` }} />
          </div>
        ))}
      </div>
    </div>
  );
}

function CallsArt() {
  return (
    <div className="art art-calls" aria-hidden="true">
      <div className="art-pack">
        {Array.from({ length: CALLS_PER_PACK }, (_, i) => (
          <i key={i} style={{ animationDelay: `${i * 0.6}s` }} />
        ))}
      </div>
      <div className="art-meter">
        <span className="art-meter-label">{PACK}</span>
        <span className="art-meter-bar">
          <i />
        </span>
        <span className="art-meter-price">{PRICE}</span>
      </div>
    </div>
  );
}

/** Two wide cards under the tiers: what Cloud AI does, and how paying per call works. */
export function PricingExplainers({ more = "#/pricing" }: { more?: string }) {
  return (
    <div className="explainers">
      <a className="explainer" href={more}>
        <CloudArt />
        <span className="explainer-link">
          Learn about Cloud AI <span aria-hidden="true">›</span>
        </span>
        <h3>
          Nothing to download
          <Soon />
        </h3>
        <p>
          No {gb(FULL_MB)} of models and no busy fan: Cloud AI turns your calls into transcripts, summaries and notes, so
          any laptop or desktop keeps up.
        </p>
      </a>
      <a className="explainer" href="#/refunds">
        <CallsArt />
        <span className="explainer-link">
          How buying works <span aria-hidden="true">›</span>
        </span>
        <h3>
          Pay per call, nothing renews
          <Soon />
        </h3>
        <p>
          {PACK} for {PRICE}. Each call Cloud AI works on uses one; when they&apos;re gone, Cloud AI pauses until you buy
          more.
        </p>
      </a>
    </div>
  );
}

// ── comparison ───────────────────────────────────────────────────────────────

type Cell = boolean | string;
interface Group {
  icon: IconName;
  tone: "coral" | "blue" | "green" | "amber";
  title: string;
  blurb: string;
  rows: { name: string; free: Cell; cloud: Cell }[];
}

const GROUPS: Group[] = [
  {
    icon: "mic",
    tone: "coral",
    title: "Recording and transcripts",
    blurb: "Calls from your browser tab, turned into text.",
    rows: [
      { name: "Meet, Zoom and Teams in the browser", free: true, cloud: true },
      { name: "Upload a recording", free: true, cloud: true },
      { name: "Where speech becomes text", free: "Your computer", cloud: "The cloud" },
      { name: "Model download", free: "Once", cloud: "None" },
      { name: "Speaker names and colours", free: true, cloud: true },
    ],
  },
  {
    icon: "sparkle",
    tone: "amber",
    title: "Notes and insights",
    blurb: "What was said, decided and owed.",
    rows: [
      { name: "Summary and key points", free: true, cloud: true },
      { name: "Action items", free: true, cloud: true },
      { name: "People insights", free: true, cloud: true },
      { name: "Written by", free: "Models on your computer", cloud: "Cloud AI" },
      { name: "Re-run on the same content", free: "Free", cloud: "Free, no extra call" },
      { name: "Interview reviews of a collection", free: "On your computer", cloud: "One call per review and one per comparison" },
    ],
  },
  {
    icon: "users",
    tone: "blue",
    title: "Workspace",
    blurb: "Your team's meetings, kept together and private.",
    rows: [
      { name: "Sealed workspace for your team", free: true, cloud: true },
      { name: "Search every transcript", free: true, cloud: true },
      { name: "Playback with the line highlighted", free: true, cloud: true },
      { name: "Share excerpts by link", free: true, cloud: true },
      { name: "Collections and interview reviews", free: true, cloud: true },
    ],
  },
  {
    icon: "card",
    tone: "green",
    title: "Buying",
    blurb: "Pay once for what you use.",
    rows: [
      { name: "Price", free: "$0", cloud: `${PRICE} / ${PACK}` },
      { name: "Calls", free: "Unlimited", cloud: `${CALLS_PER_PACK} per pack, buy more anytime` },
      { name: "Renews", free: "Never", cloud: "Never" },
      { name: "Works on", free: "A recent laptop or desktop", cloud: "Any laptop or desktop" },
      { name: "Storage for models", free: gb(FULL_MB), cloud: "None" },
    ],
  },
];

function CellView({ v }: { v: Cell }) {
  if (v === true)
    return (
      <span className="cmp-yes" aria-label="Included">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m3.5 8.5 3 3 6-6.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  if (v === false) return <span className="cmp-no" aria-label="Not included">—</span>;
  return <span>{v}</span>;
}

/** Free and Cloud AI compared, in groups, with the plan names stuck to the top. */
export function CompareTable() {
  return (
    <section className="cmp" aria-labelledby="cmp-title">
      <h2 id="cmp-title" className="cmp-h">
        Compare plans
      </h2>
      <div className="cmp-head" aria-hidden="true">
        <span />
        <span>Free</span>
        <span className="cmp-cloud">
          Cloud AI
          <Soon />
        </span>
      </div>
      {GROUPS.map((g) => (
        <div key={g.title} className="cmp-group">
          <div className="cmp-group-head">
            <span className={`cmp-ico ${g.tone}`}>
              <TierIcon name={g.icon} size={16} />
            </span>
            <div>
              <h3>{g.title}</h3>
              <p>{g.blurb}</p>
            </div>
          </div>
          <table className="cmp-table">
            <thead className="sr-only-head">
              <tr>
                <th scope="col">Feature</th>
                <th scope="col">Free</th>
                <th scope="col">Cloud AI</th>
              </tr>
            </thead>
            <tbody>
              {g.rows.map((r) => (
                <tr key={r.name}>
                  <th scope="row">{r.name}</th>
                  <td>
                    <CellView v={r.free} />
                  </td>
                  <td>
                    <CellView v={r.cloud} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}

// ── what your computer needs ─────────────────────────────────────────────────

/** What each plan asks of the computer, and what a slow one is like on the free plan. */
export function ComputerNeeds() {
  return (
    <section className="needs" aria-labelledby="needs-title">
      <h2 id="needs-title" className="cmp-h">
        What your computer needs
      </h2>
      <div className="needs-grid">
        <div className="needs-card">
          <p className="needs-tag free">Free</p>
          <h3>A capable computer does the work</h3>
          <ul className="needs-list">
            <li>
              <TierIcon name="download" size={16} />
              <span>
                <b>{gb(FULL_MB)} free storage</b> for the models (speech {gb(SPEECH.best.sizeMb)}, notes{" "}
                {gb(WRITERS.better.sizeMb)}, tone and voices). The lightest set is {gb(LIGHT_MB)}, less accurate.
              </span>
            </li>
            <li>
              <TierIcon name="laptop" size={16} />
              <span>
                <b>A graphics chip with WebGPU</b> and <b>8 or more processor cores</b> for the best speech model; 8 GB
                of memory or more, 16 GB is better.
              </span>
            </li>
            <li>
              <TierIcon name="search" size={16} />
              <span>
                <b>Chrome, Brave or Edge</b> on a laptop or desktop, with the call&apos;s tab open while it records.
              </span>
            </li>
          </ul>
          <div className="needs-warn">
            <p>On an older or slower computer:</p>
            <ul>
              <li>transcripts can fall behind the call and finish minutes later</li>
              <li>fans spin up, the battery drains and the laptop runs hot</li>
              <li>the call itself and other apps can stutter while models run</li>
              <li>Sylence picks a smaller model, which makes more mistakes</li>
              <li>the first download takes a while on a slow connection</li>
            </ul>
          </div>
        </div>
        <div className="needs-card cloud">
          <p className="needs-tag cloud">
            Cloud AI
            <Soon />
          </p>
          <h3>Any computer is enough</h3>
          <ul className="needs-list">
            <li>
              <TierIcon name="cloud" size={16} />
              <span>
                <b>No models to download</b> and no storage to free up: transcription and analysis run in the cloud.
              </span>
            </li>
            <li>
              <TierIcon name="laptop" size={16} />
              <span>
                <b>Old or new, any laptop or desktop</b> where Chrome, Brave or Edge runs, including Chromebooks.
              </span>
            </li>
            <li>
              <TierIcon name="sparkle" size={16} />
              <span>
                <b>Your computer stays cool and quiet</b>: the call runs smoothly and the battery lasts, because the
                heavy work happens elsewhere.
              </span>
            </li>
            <li>
              <TierIcon name="refresh" size={16} />
              <span>
                <b>The best model every time</b>, whatever your computer, and the notes are ready soon after the call.
              </span>
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
}

// ── the pricing page ─────────────────────────────────────────────────────────

const QA: { q: string; a: ReactNode }[] = [
  {
    q: "Is it a subscription?",
    a: <p>No. You pay once for {PACK} and nothing renews. You&apos;re never charged again unless you buy another pack.</p>,
  },
  {
    q: "What counts as a call?",
    a: (
      <p>
        One meeting Cloud AI transcribes and analyzes, whatever its length; one interview review; or one comparison of
        candidates. Re-running on the same content is free; once a transcript or a brief changes, the next run uses a call.
        If Cloud AI can&apos;t finish, the call goes back to your balance.
      </p>
    ),
  },
  {
    q: "What happens when my calls run out?",
    a: <p>Cloud AI pauses until you buy more. Your meetings stay in your workspace, and the free plan keeps working.</p>,
  },
  {
    q: "Do prices include tax?",
    a: (
      <p>
        No. Prices are in US dollars before tax. Sylence is sold by Calimero Limited, registered in the United Kingdom, and
        any VAT or sales tax that applies is worked out from your billing address and shown at checkout before you pay.
      </p>
    ),
  },
  {
    q: "Can I get a refund?",
    a: (
      <p>
        No, purchases are final, so start on the free plan first. See the <a href="#/refunds">refund policy</a>.
      </p>
    ),
  },
];

/** `#/pricing`: the tiers, the explainers, how to pay, the comparison and the questions. */
export function PricingPage() {
  useEffect(() => {
    const before = document.title;
    document.title = "Sylence pricing";
    if (!navigator.userAgent.includes("jsdom")) window.scrollTo(0, 0);
    return () => {
      document.title = before;
    };
  }, []);
  return (
    <div className="pricing-page" data-testid="info-pricing">
      <header className="pricing-hero">
        <span className="pricing-eyebrow">Pricing</span>
        <h1 id="info-title">
          Record free.
          <br />
          <span className="grad">{CLOUD_AI_READY ? "Pay only for Cloud AI." : "Cloud AI is coming soon."}</span>
        </h1>
        {CLOUD_AI_READY ? (
          <p>
            Everything runs free on your own computer. When you&apos;d rather not download anything, {PACK} with Cloud AI are{" "}
            {PRICE}, paid once.
          </p>
        ) : (
          <p>Everything runs free on your own computer. Cloud AI, with nothing to download, is coming soon.</p>
        )}
      </header>
      <PricingTiers />
      <PricingExplainers more="#/faq" />
      <ComputerNeeds />
      <CompareTable />
      <section className="pricing-qa" aria-labelledby="qa-title">
        <h2 id="qa-title" className="cmp-h">
          Questions
        </h2>
        <div className="faq">
          {QA.map((item) => (
            <details key={item.q} className="faq-item">
              <summary>
                <span>{item.q}</span>
                <svg className="faq-chev" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <div className="faq-a">{item.a}</div>
            </details>
          ))}
        </div>
        <p className="pricing-foot">
          Buying is covered by the <a href="#/terms">terms of service</a> and the <a href="#/refunds">refund policy</a>.
          More in the <a href="#/faq">FAQ</a>.
        </p>
      </section>
    </div>
  );
}
