import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "./ui";
import { CLOUD_AI_READY } from "./lib/analyzeWith";
import { CALLS_PER_PACK } from "./lib/billing";
import { FEATURES, planLabel, type Plan } from "./lib/features";
import "./tutorial.css";

const SEEN_KEY = "mero-sylence:tutorial-seen";

/** Whether this browser has seen the tutorial (it opens by itself the first time). */
export function tutorialSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

function markSeen() {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* a per-browser convenience */
  }
}

// ── the drawings: small scenes that loop while their step is shown ──────────

function SceneExtension() {
  return (
    <div className="ts ts-ext" aria-hidden="true">
      <div className="ts-browser">
        <div className="ts-bar">
          <i />
          <i />
          <i />
          <span className="ts-omni" />
          <span className="ts-ext-slot">
            <img src="./favicon.svg" alt="" width={18} height={18} />
          </span>
        </div>
        <div className="ts-page">
          <span className="ts-store-card">
            <img src="./favicon.svg" alt="" width={28} height={28} />
            <b>Sylence</b>
            <span className="ts-add">Add to Chrome</span>
          </span>
        </div>
      </div>
    </div>
  );
}

function SceneWorkspace() {
  return (
    <div className="ts ts-ws" aria-hidden="true">
      <div className="ts-key">
        <Icon name="key" size={22} />
        <span className="ts-tick">
          <Icon name="check" size={12} />
        </span>
      </div>
      <div className="ts-form">
        <span className="ts-label">Workspace name</span>
        <span className="ts-input">
          <span className="ts-typed">Launch team</span>
          <span className="ts-caret" />
        </span>
        <span className="ts-btn">Start a workspace</span>
      </div>
    </div>
  );
}

function SceneRecord() {
  return (
    <div className="ts ts-rec" aria-hidden="true">
      <div className="ts-tiles">
        {["J", "E", "S", "Y"].map((l, i) => (
          <span key={l} className="ts-tile" style={{ animationDelay: `${i * 0.9}s` }}>
            <span className="ts-avatar">{l}</span>
          </span>
        ))}
      </div>
      <div className="ts-recbar">
        <span className="ts-dot" /> Recording · 00:42
        <span className="ts-levels">
          <i />
          <i />
          <i />
          <i />
        </span>
      </div>
    </div>
  );
}

function SceneSaved() {
  return (
    <div className="ts ts-saved" aria-hidden="true">
      <div className="ts-laptop">
        <span className="ts-chip">speech → text</span>
      </div>
      <div className="ts-flow">
        <i />
        <i />
        <i />
      </div>
      <div className="ts-vault">
        <Icon name="key" size={20} />
        <span>Secure enclave</span>
      </div>
    </div>
  );
}

function ScenePlayback() {
  return (
    <div className="ts ts-play" aria-hidden="true">
      <div className="ts-player">
        <span className="ts-pbtn">
          <Icon name="pause" size={12} />
        </span>
        <span className="ts-track">
          <i />
        </span>
      </div>
      <ol className="ts-lines">
        <li>
          <b className="ts-who amber">Eve</b> Let&apos;s lock the roadmap.
        </li>
        <li>
          <b className="ts-who blue">John</b> Pricing goes first.
        </li>
        <li>
          <b className="ts-who green">Sam</b> I&apos;ll update it tomorrow.
        </li>
      </ol>
    </div>
  );
}

function SceneTeam() {
  return (
    <div className="ts ts-team" aria-hidden="true">
      <div className="ts-share">
        <i className="amber" />
        <i className="blue" />
        <i className="green" />
      </div>
      <ul className="ts-todos">
        <li>
          <span className="ts-check" /> Send the deck · John
        </li>
        <li>
          <span className="ts-check" /> Update pricing · Sam
        </li>
      </ul>
      <div className="ts-people">
        <span className="amber">E</span>
        <span className="blue">J</span>
        <span className="green">S</span>
        <span className="ts-plus">
          <Icon name="plus" size={12} />
        </span>
      </div>
    </div>
  );
}

/** A small cloud, for the Cloud AI scenes (the icon set has none). */
function CloudGlyph({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7.5 18.5a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17.6 9.6 3.5 3.5 0 0 1 17 18.5H7.5Z" />
    </svg>
  );
}

/** For `.ts-rise`: children rise in one after another, `--i` staggering each entrance. */
const stagger = (i: number) => ({ "--i": i }) as CSSProperties;

function SceneUpload() {
  return (
    <div className="ts ts-up" aria-hidden="true">
      <span className="ts-file">
        <Icon name="wave" size={16} />
        <b>Team sync.mp3</b>
      </span>
      <div className="ts-drop">
        <Icon name="upload" size={20} />
        <span className="ts-fill">
          <i />
        </span>
        <span className="ts-drop-label">Transcribing…</span>
      </div>
    </div>
  );
}

function SceneSummary() {
  return (
    <div className="ts ts-sum" aria-hidden="true">
      <div className="ts-card">
        <span className="ts-card-head">
          <Icon name="sparkle" size={13} /> Summary
        </span>
        {[92, 78, 64].map((w, i) => (
          <span key={w} className="ts-text-line ts-rise" style={{ ...stagger(i), width: `${w}%` }} />
        ))}
        <span className="ts-card-head">
          <Icon name="check" size={13} /> Action items
        </span>
        <ul className="ts-todos">
          <li className="ts-rise" style={stagger(3)}>
            <span className="ts-check" /> Send the deck · John
          </li>
          <li className="ts-rise" style={stagger(4)}>
            <span className="ts-check" /> Book the room · Eve
          </li>
        </ul>
      </div>
    </div>
  );
}

function SceneActions() {
  return (
    <div className="ts ts-acts" aria-hidden="true">
      <span className="ts-card-head">
        <Icon name="list" size={13} /> Open action items
      </span>
      <ul className="ts-todos">
        {[
          { t: "Update pricing", who: "Sam", c: "green" },
          { t: "Send the deck", who: "John", c: "blue" },
          { t: "Book the room", who: "Eve", c: "amber" },
        ].map((a, i) => (
          <li key={a.t} className="ts-rise" style={stagger(i)}>
            <span className="ts-check" />
            {a.t}
            <span className={`ts-assignee ${a.c}`} style={{ animationDelay: `${0.6 + i * 0.8}s` }}>
              {a.who}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SceneSearch() {
  return (
    <div className="ts ts-find" aria-hidden="true">
      <span className="ts-input ts-search">
        <Icon name="search" size={14} />
        <span className="ts-typed ts-typed-7">pricing</span>
        <span className="ts-caret" />
      </span>
      <ul className="ts-results">
        {[
          { m: "Weekly sync", who: "John", c: "blue" },
          { m: "Launch plan", who: "Eve", c: "amber" },
          { m: "Sales review", who: "Sam", c: "green" },
        ].map((r, i) => (
          <li key={r.m} className="ts-result" style={stagger(i)}>
            <b>{r.m}</b>
            <span>
              <b className={`ts-who ${r.c}`}>{r.who}</b>… the <mark>pricing</mark> page…
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SceneCollection() {
  return (
    <div className="ts ts-coll" aria-hidden="true">
      <div className="ts-card">
        <span className="ts-card-head">
          <Icon name="users" size={13} /> Hiring · Designer
          <span className="ts-cloud">
            <CloudGlyph size={13} /> Cloud AI
          </span>
        </span>
        {[
          { who: "Alex", w: 86, c: "green" },
          { who: "Sam", w: 68, c: "blue" },
          { who: "Eve", w: 52, c: "amber" },
        ].map((r, i) => (
          <span key={r.who} className="ts-rank ts-rise" style={stagger(i)}>
            <b>{i + 1}</b>
            <span className="ts-rank-name">{r.who}</span>
            <span className={`ts-meter ${r.c}`}>
              <i style={{ width: `${r.w}%` }} />
            </span>
          </span>
        ))}
        <span className="ts-export">
          <Icon name="download" size={12} /> Export
        </span>
      </div>
    </div>
  );
}

function SceneShare() {
  return (
    <div className="ts ts-excerpt" aria-hidden="true">
      <ol className="ts-lines">
        <li>
          <b className="ts-who amber">Eve</b> Let&apos;s lock the roadmap.
        </li>
        <li className="ts-picked">
          <b className="ts-who blue">John</b> Pricing goes first.
        </li>
        <li className="ts-picked">
          <b className="ts-who green">Sam</b> I&apos;ll update it tomorrow.
        </li>
      </ol>
      <span className="ts-linkchip">
        <Icon name="link" size={13} /> Link copied
      </span>
    </div>
  );
}

function ScenePeople() {
  return (
    <div className="ts ts-ppl" aria-hidden="true">
      {[
        { who: "Eve", w: 100, c: "amber", tone: "Upbeat" },
        { who: "John", w: 56, c: "blue", tone: "Calm" },
        { who: "Sam", w: 37, c: "green", tone: "Curious" },
      ].map((p, i) => (
        <span key={p.who} className="ts-person ts-rise" style={stagger(i)}>
          <span className={`ts-face ${p.c}`}>{p.who[0]}</span>
          <span className="ts-person-main">
            <b>{p.who}</b>
            <span className={`ts-meter ${p.c}`}>
              <i style={{ width: `${p.w}%` }} />
            </span>
          </span>
          <span className="ts-tone">{p.tone}</span>
        </span>
      ))}
    </div>
  );
}

function SceneEngines() {
  return (
    <div className="ts ts-eng" aria-hidden="true">
      <div className="ts-switch">
        <span className="ts-knob" />
        <span className="ts-opt">
          <Icon name="monitor" size={14} /> This computer
        </span>
        <span className="ts-opt">
          <CloudGlyph size={14} /> Cloud AI
        </span>
      </div>
      <div className="ts-eng-notes">
        <span className="ts-rise" style={stagger(0)}>
          <Icon name="download" size={13} /> Models download once
        </span>
        <span className="ts-rise" style={stagger(1)}>
          <CloudGlyph size={13} /> Nothing to download
        </span>
      </div>
    </div>
  );
}

function ScenePlan() {
  return (
    <div className="ts ts-plan" aria-hidden="true">
      <div className="ts-plan-card ts-rise" style={stagger(0)}>
        <b>Free</b>
        <span>
          <Icon name="monitor" size={13} /> Unlimited calls
        </span>
      </div>
      <div className="ts-plan-card cloud ts-rise" style={stagger(1)}>
        <b>
          <CloudGlyph size={14} /> Cloud AI
        </b>
        <span className="ts-calls">
          {Array.from({ length: CALLS_PER_PACK }, (_, i) => (
            <i key={i} style={{ animationDelay: `${i * 0.4}s` }} />
          ))}
        </span>
        <span>One call per meeting</span>
      </div>
    </div>
  );
}

interface Step {
  title: string;
  body: string;
  /** Which plan has it, shown as a pill. Features the pricing page lists take their plan from `FEATURES`. */
  tier: Plan;
  scene: ReactNode;
}

const STEPS: Step[] = [
  {
    title: "Add the extension",
    body: "Sylence records calls through a small extension for Chrome and Brave. Install it once from the Get the extension page.",
    tier: "both",
    scene: <SceneExtension />,
  },
  {
    title: "Sign in and pick a workspace",
    body: "Sign in with your passkey, no password. A workspace holds your team's meetings; start one or join with an invite link.",
    tier: FEATURES.workspace.plan,
    scene: <SceneWorkspace />,
  },
  {
    title: "Record the call",
    body: "Open Google Meet, Zoom or Teams in the browser, click the Sylence icon and press Record. No bot joins the call.",
    tier: FEATURES.record.plan,
    scene: <SceneRecord />,
  },
  {
    title: "Or upload a recording",
    body: "Have a recording already? Upload the audio or video file and Sylence turns it into a transcript, with who said what.",
    tier: FEATURES.upload.plan,
    scene: <SceneUpload />,
  },
  {
    title: "It's saved, privately",
    body: "The transcript and recording go to your workspace, sealed in a secure enclave only your team can open.",
    tier: "both",
    scene: <SceneSaved />,
  },
  {
    title: "Read it and play it back",
    body: "Every meeting has a transcript with who said what. Uploaded recordings play back with the line being said highlighted; click any line to jump there.",
    tier: FEATURES.playback.plan,
    scene: <ScenePlayback />,
  },
  {
    title: "Summary and action items",
    body: "Each meeting gets a short summary, its key points and the action items, with who owes each one.",
    tier: FEATURES.summary.plan,
    scene: <SceneSummary />,
  },
  {
    title: "Open action items, assigned",
    body: "The action items still open across your meetings are in one place. Assign each one to someone on the team and tick it off when it's done.",
    tier: FEATURES.actionItems.plan,
    scene: <SceneActions />,
  },
  {
    title: "Search every meeting",
    body: "Search all the transcripts in the workspace at once. Each result shows who said it; open one to read it in its meeting.",
    tier: FEATURES.search.plan,
    scene: <SceneSearch />,
  },
  {
    title: "Share an excerpt",
    body: "Pick the lines that matter and share them by link, so someone who wasn't there reads just that part.",
    tier: FEATURES.share.plan,
    scene: <SceneShare />,
  },
  {
    title: "People insights",
    body: "See who talked and how much, and the tone each person spoke in.",
    tier: FEATURES.people.plan,
    scene: <ScenePeople />,
  },
  {
    title: "Collections and interview reviews",
    body: "With Cloud AI, keep related calls together in a collection. For interviews, it reviews the calls, compares the candidates, and you can export the review.",
    tier: FEATURES.interviewReview.plan,
    scene: <SceneCollection />,
  },
  {
    title: "Bring your team",
    body: "Invite your team from People. Everyone in the workspace sees the same meetings, notes and action items.",
    tier: "both",
    scene: <SceneTeam />,
  },
  {
    title: "On your computer or with Cloud AI",
    body: "For free, models download once and do the work on your computer. With Cloud AI there's nothing to download, and any laptop or desktop keeps up.",
    tier: "both",
    scene: <SceneEngines />,
  },
  {
    title: "Your plan and calls",
    body: "The free plan has no limit on calls. Cloud AI comes in packs of calls: each meeting it works on uses one, and nothing renews.",
    tier: "cloud",
    scene: <ScenePlan />,
  },
];

const tierLabel = (tier: Plan) => planLabel(tier, CLOUD_AI_READY);

function TierPill({ tier }: { tier: Plan }) {
  const cloud = tier === "cloud";
  return (
    <span
      className={`tutorial-tier ${cloud ? (CLOUD_AI_READY ? "cloud" : "cloud soon") : "free"}`}
      data-testid="tutorial-tier"
      title={cloud && !CLOUD_AI_READY ? "Cloud AI is coming soon" : undefined}
    >
      {cloud && <CloudGlyph size={12} />}
      {tierLabel(tier)}
    </span>
  );
}

/**
 * How Sylence works, step by step: a dialog with a drawing per step, Back
 * and Next (arrow keys and a swipe too), dots to jump, and an overview of
 * every step to jump from. Each step wears a pill for the plan that has it.
 * It opens by itself the first time someone signs in on this browser; the
 * menu's "Show tutorial" opens it again. Closing it, on any step, marks it seen.
 */
export function Tutorial({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const overviewBtn = useRef<HTMLButtonElement | null>(null);
  const overviewGrid = useRef<HTMLOListElement | null>(null);
  const [step, setStep] = useState(0);
  const [overview, setOverview] = useState(false);
  const [dir, setDir] = useState<1 | -1>(1);
  const touch = useRef<number | null>(null);
  const pressedOutside = useRef(false);
  const last = STEPS.length - 1;

  const close = useCallback(() => {
    markSeen();
    onClose();
  }, [onClose]);

  const go = useCallback(
    (to: number) => {
      const next = Math.max(0, Math.min(last, to));
      setDir(next >= step ? 1 : -1);
      setStep(next);
      setOverview(false);
    },
    [last, step],
  );

  const closeOverview = useCallback(() => {
    setOverview(false);
    overviewBtn.current?.focus();
  }, []);

  // The overview opens on the step being shown.
  useEffect(() => {
    if (overview) overviewGrid.current?.querySelector<HTMLButtonElement>("[aria-current]")?.focus();
  }, [overview]);

  /** Arrow keys and Home/End move between the overview's steps, in reading order. */
  const moveInOverview = (key: string) => {
    const items = [...(overviewGrid.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const cols = overviewGrid.current ? getComputedStyle(overviewGrid.current).gridTemplateColumns.split(" ").length || 1 : 1;
    const by: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols };
    const to = key === "Home" ? 0 : key === "End" ? items.length - 1 : Math.max(0, Math.min(items.length - 1, (at < 0 ? 0 : at) + (by[key] ?? 0)));
    items[to]?.focus();
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      setStep(0);
      setOverview(false);
      if (typeof el.showModal === "function") el.showModal();
      else el.setAttribute("open", "");
    } else if (!open && el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
    }
  }, [open]);

  const s = STEPS[step]!;
  return (
    <dialog
      ref={ref}
      className="tutorial"
      aria-labelledby="tutorial-title"
      data-testid="tutorial"
      onClose={close}
      onMouseDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget) close();
        pressedOutside.current = false;
      }}
      onCancel={(e) => {
        // Escape leaves the overview first, then the tutorial.
        if (!overview) return;
        e.preventDefault();
        closeOverview();
      }}
      onKeyDown={(e) => {
        if (overview) {
          if (["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
            e.preventDefault();
            moveInOverview(e.key);
          }
          return;
        }
        if (e.key === "ArrowRight") go(step + 1);
        if (e.key === "ArrowLeft") go(step - 1);
      }}
      onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
      onTouchEnd={(e) => {
        const from = touch.current;
        const to = e.changedTouches[0]?.clientX;
        touch.current = null;
        if (overview || from === null || to === undefined || Math.abs(to - from) < 48) return;
        go(to < from ? step + 1 : step - 1);
      }}
    >
      {open && (
        <div className="tutorial-body">
          <button
            ref={overviewBtn}
            type="button"
            className={`icon-btn tutorial-all${overview ? " on" : ""}`}
            aria-label="All steps"
            aria-expanded={overview}
            aria-controls="tutorial-overview"
            onClick={() => (overview ? closeOverview() : setOverview(true))}
          >
            <Icon name="list" />
          </button>
          <button type="button" className="icon-btn tutorial-x" aria-label="Close tutorial" onClick={close}>
            <Icon name="x" />
          </button>
          {overview ? (
            <div className="tutorial-overview">
              <h2 id="tutorial-title">All steps</h2>
              <ol id="tutorial-overview" ref={overviewGrid} aria-labelledby="tutorial-title">
                {STEPS.map((t, i) => (
                  <li key={t.title} style={stagger(i)}>
                    <button
                      type="button"
                      aria-current={i === step ? "step" : undefined}
                      aria-label={`Step ${i + 1}: ${t.title}, ${tierLabel(t.tier)}`}
                      onClick={() => {
                        go(i);
                        overviewBtn.current?.focus();
                      }}
                    >
                      <span className="tutorial-overview-n">{i + 1}</span>
                      <span className="tutorial-overview-t">{t.title}</span>
                      <TierPill tier={t.tier} />
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          ) : (
            <>
              <div className={`tutorial-stage ${dir === 1 ? "fwd" : "back"}`} key={step}>
                {s.scene}
              </div>
              <div className="tutorial-copy" key={`c${step}`}>
                <div className="tutorial-meta">
                  <span className="tutorial-step">
                    Step {step + 1} of {STEPS.length}
                  </span>
                  <TierPill tier={s.tier} />
                </div>
                <h2 id="tutorial-title">{s.title}</h2>
                <p>{s.body}</p>
              </div>
            </>
          )}
          <div className="tutorial-nav">
            <button type="button" className="btn ghost" onClick={() => go(step - 1)} disabled={step === 0}>
              <Icon name="left" /> Back
            </button>
            <div className="tutorial-dots" role="tablist" aria-label="Tutorial steps">
              {STEPS.map((t, i) => (
                <button
                  key={t.title}
                  type="button"
                  role="tab"
                  aria-selected={i === step}
                  aria-label={`Step ${i + 1}: ${t.title}`}
                  className={i === step ? "on" : ""}
                  onClick={() => go(i)}
                />
              ))}
            </div>
            {step < last ? (
              <button type="button" className="btn primary" onClick={() => go(step + 1)} autoFocus>
                Next <Icon name="right" />
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={close}>
                Get started
              </button>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
