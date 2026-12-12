import { useEffect, useRef, useState } from "react";
import type { Brief, FolderMeeting, Report, Review } from "./generated/client";
import { CLOUD_AI_READY } from "./lib/analyzeWith";
import { BILLING_ENABLED, OUT_OF_CREDITS_CODE } from "./lib/billing";
import { BuyCreditsLink } from "./PlanCredits";
import { formatClock, formatWhen, markdownFileName } from "./lib/transcript";
import { lensHtml, lensMarkdown, printHtml, summarizeLens } from "./lib/lensReport";
import { saveFile } from "./lib/saveFile";
import { inPopover, Popover } from "./Popover";
import { usePresence } from "./usePresence";
import type { useLens } from "./useLens";
import { lensEta, type LensState } from "./LensRuns";
import { LensLoader } from "./LensLoader";
import { PersonName } from "./names";
import { Callout, Icon } from "./ui";

type Lens = ReturnType<typeof useLens>;

/** What a review does with the calls, under the heading. */
const LENS_NOTE = "Cloud AI grades each call against the brief; the transcripts are sent there. Tone is still read on this laptop.";

/** "Review the calls": the run button, its progress and what came of it. */
export function LensRunner({
  lens,
  ready,
  calls,
  toRead,
  report,
  onEditBrief,
  seed,
}: {
  lens: Pick<Lens, "state" | "run" | "cancel">;
  /** The brief says enough to judge against. */
  ready: boolean;
  calls: number;
  /** Calls with no review, or one that is out of date. */
  toRead: number;
  report: Report | null;
  onEditBrief: () => void;
  /** Picks the loader's details (the collection's id). */
  seed?: string;
}) {
  const { state } = lens;
  if (!ready) {
    return (
      <section className="card lens-runner" data-testid="lens-runner">
        <div className="lens-runner-empty">
          <Icon name="form" size={18} />
          <div>
            <p className="lens-runner-title">Write the brief first</p>
            <p className="dim">Each call is graded against the role's brief: the job title and what to look for, at least.</p>
          </div>
          <button type="button" className="btn small primary" onClick={onEditBrief} data-testid="write-brief">
            Write the brief
          </button>
        </div>
      </section>
    );
  }
  if (calls === 0) {
    return (
      <section className="card lens-runner" data-testid="lens-runner">
        <p className="dim">Add the interview calls on the Calls tab, then review them here.</p>
      </section>
    );
  }
  if (state.phase === "queued") {
    return (
      <section className="card lens-runner" data-testid="lens-runner">
        <div className="lens-progress" role="status" aria-live="polite" data-testid="lens-queued">
          <div className="lens-progress-row">
            <span>
              <strong>Queued.</strong> Another review is running: ‘{state.behind}’. This one starts when it&apos;s done.
            </span>
            <button type="button" className="btn small ghost" onClick={lens.cancel}>
              Cancel
            </button>
          </div>
        </div>
      </section>
    );
  }
  if (state.phase === "running") return <LensProgressView state={state} onCancel={lens.cancel} seed={seed} />;
  const upToDate = toRead === 0 && report !== null;
  return (
    <section className="card lens-runner" data-testid="lens-runner">
      <div className="card-head">
        <h2>Review the calls</h2>
        {!CLOUD_AI_READY && <span className="soon-tag">Coming soon</span>}
      </div>
      <p className="dim lens-note" data-testid="lens-note">
        {CLOUD_AI_READY ? LENS_NOTE : "Reviewing interviews needs Cloud AI: grading answers against a brief takes a stronger model than a laptop runs."}
        {CLOUD_AI_READY && BILLING_ENABLED && (
          <>
            {" "}
            Each call Cloud AI reviews uses one of your calls, unless it already used one.
          </>
        )}
      </p>
      {CLOUD_AI_READY && (
        <div className="lens-actions">
          {upToDate ? (
            <>
              <span className="dim small" role="status">
                <Icon name="check" size={14} /> Every call is reviewed against the current brief.
              </span>
              <button type="button" className="btn small ghost" onClick={() => void lens.run(true)} data-testid="run-lens">
                <Icon name="back" size={14} /> Review all again
              </button>
            </>
          ) : (
            <button type="button" className="btn small primary" onClick={() => void lens.run()} data-testid="run-lens">
              <Icon name="wave" size={14} /> {toRead === 0 ? "Compare the candidates" : `Review ${toRead} ${toRead === 1 ? "call" : "calls"}`}
            </button>
          )}
        </div>
      )}
      {state.phase === "done" && <LensOutcomeNote outcome={state.outcome} />}
      {state.phase === "error" && (
        <p className="err small" role="alert">
          {state.message} {state.code === OUT_OF_CREDITS_CODE && <BuyCreditsLink />}
        </p>
      )}
    </section>
  );
}

/** A review under way: the loader, the step, the bar and how long is left. */
function LensProgressView({ state, onCancel, seed }: { state: Extract<LensState, { phase: "running" }>; onCancel: () => void; seed?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, []);
  const pct = Math.round(state.fraction * 100);
  const calls = Math.max(0, state.of - 1);
  const eta = lensEta(state, Math.max(now, state.stepAt));
  return (
    <section className="card lens-runner" data-testid="lens-runner">
      <div className="lens-progress" role="status" aria-live="polite">
        <div className="lens-progress-main">
          <LensLoader seed={seed} />
          <div className="lens-progress-text">
            <span>{state.step}</span>
            <span className="dim small" data-testid="lens-eta">
              {calls > 0 && `Call ${Math.min(calls, state.done + 1)} of ${calls} · `}
              {eta ?? "Timing the first call…"}
            </span>
          </div>
          <button type="button" className="btn small ghost" onClick={onCancel}>
            Cancel
          </button>
        </div>
        <div className="lens-bar" role="progressbar" aria-label="Reviewing the calls" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span style={{ width: `${pct}%` }} />
        </div>
      </div>
    </section>
  );
}

function LensOutcomeNote({ outcome }: { outcome: Extract<Lens["state"], { phase: "done" }>["outcome"] }) {
  const parts = [`Reviewed ${outcome.read} ${outcome.read === 1 ? "call" : "calls"}`];
  if (outcome.cached) parts.push(`${outcome.cached} already up to date`);
  return (
    <div className="lens-outcome" role="status">
      <p className="dim small">
        {parts.join(", ")}.{outcome.compared ? " The ranking below is updated." : ""}
      </p>
      {outcome.failed.length > 0 && (
        <Callout title={outcome.failed.length === 1 ? "One call wasn't fully reviewed" : `${outcome.failed.length} calls weren't fully reviewed`}>
          {outcome.failed.map((f) => `${f.title || "A call"}: ${f.reason}`).join(" · ")}
        </Callout>
      )}
      {outcome.uncompared && <Callout title="Ranked by score only">{outcome.uncompared}</Callout>}
    </div>
  );
}

/** A score from 0 to 100 as a bar and its number; a dash when there is none. */
export function ScoreBar({ value, label }: { value: number | null | undefined; label: string }) {
  if (value === null || value === undefined) return <span className="dim">—</span>;
  const tone = value >= 70 ? "high" : value >= 45 ? "mid" : "low";
  return (
    <span className={`score ${tone}`} aria-label={`${label}: ${value} out of 100`}>
      <span className="score-track" aria-hidden="true">
        <span style={{ width: `${value}%` }} />
      </span>
      <span className="score-n">{value}</span>
    </span>
  );
}

/**
 * The comparison and every review: the best fit and why, the ranked table
 * (overall, attitude, knowledge, each criterion), then each call's review
 * with its graded answers and the candidate's own words as evidence. Calls
 * not reviewed yet are listed with a button to review just that one.
 */
export function LensResults({
  collection,
  items,
  reviews,
  report,
  stale,
  brief,
  running,
  onReview,
  onOpenMeeting,
}: {
  /** The collection's name, for the exports. */
  collection: string;
  items: readonly FolderMeeting[];
  reviews: readonly Review[];
  report: Report | null;
  /** Calls whose review is missing or out of date. */
  stale: ReadonlySet<string>;
  brief: Brief;
  /** A run is going: no new one starts. */
  running: boolean;
  onReview: (meetingId: string) => void;
  onOpenMeeting: (id: string, seq?: number) => void;
}) {
  const summary = summarizeLens(items, reviews, report);
  const { ordered, best, reason, risk, title } = summary;
  const byId = new Map(reviews.map((r) => [r.meetingId, r]));
  const share = { collection, brief, summary, comparedAt: report?.updatedAt ?? "" };
  const notReviewed = items.filter((i) => !byId.has(i.meeting.id));
  const criteria = brief.criteria.map((c) => c.name);

  if (!reviews.length && !notReviewed.length) return null;
  return (
    <div className="lens-results" data-testid="lens-results">
      {best && (
        <section className="card lens-best" aria-labelledby="lens-best-title" data-testid="lens-best">
          <span className="lens-best-mark" aria-hidden="true">
            <Icon name="sparkle" size={16} />
          </span>
          <div className="lens-best-body">
            <p className="lens-kicker">Best fit so far</p>
            <h2 id="lens-best-title">
              {best.name} <span className="dim lens-best-call">· {title.get(best.meetingId) ?? "a call"}</span>
            </h2>
            <p>{reason}</p>
            <p className="dim small">A recommendation from the scores and the evidence, not a decision. Read the answers before you choose.</p>
          </div>
          <span className="lens-best-score">
            {best.overall}
            <span className="dim">/100</span>
          </span>
        </section>
      )}
      {ordered.length > 0 && (
        <section className="card lens-table-card" aria-labelledby="lens-rank-title">
          <div className="card-head">
            <h2 id="lens-rank-title">Ranking</h2>
            {report && (
              <span className="dim small">
                Compared by <PersonName account={report.updatedBy} /> · {formatWhen(report.updatedAt)}
              </span>
            )}
            <LensExportMenu name={`${collection} review`} markdown={() => lensMarkdown(share)} html={() => lensHtml(share)} />
          </div>
          <div className="lens-table-scroll">
            <table className="lens-table" data-testid="lens-ranking">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Candidate</th>
                  <th scope="col">Overall</th>
                  <th scope="col">Attitude</th>
                  <th scope="col">Knowledge</th>
                  {criteria.map((c) => (
                    <th scope="col" key={c}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ordered.map((r, i) => (
                  <tr key={r.meetingId} data-testid="lens-row">
                    <td className="lens-rank">{i + 1}</td>
                    <th scope="row">
                      <a href={`#review-${r.meetingId}`} className="lens-name">
                        {r.name}
                      </a>
                      <span className="dim small lens-call">{title.get(r.meetingId) ?? ""}</span>
                      {stale.has(r.meetingId) && <span className="soon-tag">Out of date</span>}
                    </th>
                    <td>
                      <ScoreBar value={r.overall} label="Overall" />
                    </td>
                    <td>
                      <ScoreBar value={r.attitude?.score} label="Attitude" />
                    </td>
                    <td>
                      <ScoreBar value={r.knowledge} label="Knowledge" />
                    </td>
                    {criteria.map((c) => (
                      <td key={c}>
                        <ScoreBar value={r.criteria.find((x) => x.name.toLowerCase() === c.toLowerCase())?.score} label={c} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {ordered.map((r) => (
        <ReviewCard
          key={r.meetingId}
          review={r}
          title={title.get(r.meetingId) ?? ""}
          risk={risk.get(r.meetingId) || r.risk}
          stale={stale.has(r.meetingId)}
          running={running}
          onReview={() => onReview(r.meetingId)}
          onOpenMeeting={onOpenMeeting}
        />
      ))}
      {notReviewed.length > 0 && (
        <section className="card" aria-labelledby="lens-todo-title">
          <div className="card-head">
            <h2 id="lens-todo-title">Not reviewed yet</h2>
          </div>
          <ul className="lens-todo">
            {notReviewed.map(({ meeting: m }) => (
              <li key={m.id}>
                <span className="lens-todo-title">{m.title}</span>
                <span className="dim small">{formatWhen(m.startedAt)}</span>
                <span className="spacer" />
                {CLOUD_AI_READY && (
                  <button type="button" className="btn small" disabled={running} onClick={() => onReview(m.id)} data-testid="review-call">
                    Review this call
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function ReviewCard({
  review: r,
  title,
  risk,
  stale,
  running,
  onReview,
  onOpenMeeting,
}: {
  review: Review;
  title: string;
  risk: string;
  stale: boolean;
  running: boolean;
  onReview: () => void;
  onOpenMeeting: (id: string, seq?: number) => void;
}) {
  return (
    <section className="card lens-review" id={`review-${r.meetingId}`} aria-label={`Review of ${r.name}`} data-testid="lens-review">
      <div className="card-head">
        <h2>{r.name}</h2>
        <span className="dim small">{title}</span>
        {stale && <span className="soon-tag">Out of date</span>}
        <span className="spacer" />
        <button type="button" className="btn small ghost" onClick={() => onOpenMeeting(r.meetingId)}>
          Open call
        </button>
        {CLOUD_AI_READY && (
          <button type="button" className="btn small ghost" disabled={running} onClick={onReview} data-testid="review-call">
            <Icon name="back" size={14} /> Review again
          </button>
        )}
      </div>
      <div className="lens-scores">
        <div>
          <span className="lens-label">Overall</span>
          <ScoreBar value={r.overall} label="Overall" />
        </div>
        <div>
          <span className="lens-label">Attitude</span>
          <ScoreBar value={r.attitude?.score} label="Attitude" />
        </div>
        <div>
          <span className="lens-label">Knowledge</span>
          <ScoreBar value={r.knowledge} label="Knowledge" />
        </div>
      </div>
      {r.summary && <p className="lens-summary">{r.summary}</p>}
      {risk && (
        <p className="lens-risk">
          <Icon name="alert" size={14} /> <span>{risk}</span>
        </p>
      )}
      {r.attitude?.note && <p className="dim small lens-attitude">{r.attitude.note}</p>}
      {r.answers.length > 0 && (
        <details className="lens-answers" open={r.answers.length <= 3}>
          <summary>
            {r.answers.length} graded {r.answers.length === 1 ? "answer" : "answers"}
          </summary>
          <ol>
            {r.answers.map((a, i) => (
              <li key={i} className="lens-answer">
                <div className="lens-answer-head">
                  <span className="lens-question">{a.question}</span>
                  <ScoreBar value={a.score} label={a.question} />
                </div>
                {a.note && <p className="dim small">{a.note}</p>}
                {a.confidence < 50 && <p className="small lens-unsure">The model's evidence for this grade didn't hold up: read the call.</p>}
                {a.quotes.map((q) => (
                  <button key={q.seq} type="button" className="lens-quote" onClick={() => onOpenMeeting(r.meetingId, q.seq)} title="Open the call at this line">
                    <span className="lens-quote-at">{formatClock(q.startMs)}</span> “{q.text}”
                  </button>
                ))}
              </li>
            ))}
          </ol>
        </details>
      )}
      {r.criteria.length > 0 && (
        <ul className="lens-criteria">
          {r.criteria.map((c) => (
            <li key={c.name}>
              <span>{c.name}</span>
              <ScoreBar value={c.score} label={c.name} />
              {c.note && <span className="dim small">{c.note}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="dim small lens-by">
        {r.model ? `${r.model} · ` : ""}saved by <PersonName account={r.updatedBy} /> · {formatWhen(r.updatedAt)}
      </p>
    </section>
  );
}

/** "Export": the review as text to paste into a chat, a .md file, or a PDF from the print dialog. */
function LensExportMenu({ name, markdown, html }: { name: string; markdown: () => string; html: () => string }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const presence = usePresence(open);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!button.current?.contains(e.target as Node) && !inPopover(e.target)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 2_400);
    return () => clearTimeout(t);
  }, [note]);
  const pick = (fn: () => void | Promise<void>) => () => {
    setOpen(false);
    void fn();
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown());
      setNote({ ok: true, text: "Copied" });
    } catch {
      setNote({ ok: false, text: "Your browser did not let the page copy. Use Download .md instead." });
    }
  };
  return (
    <span className="lens-export">
      {note && (
        <span className={note.ok ? "dim small" : "err small"} role="status">
          {note.text}
        </span>
      )}
      <button
        ref={button}
        type="button"
        className="btn small ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        data-testid="lens-export"
      >
        <Icon name="form" size={14} /> Export <Icon name="down" size={12} />
      </button>
      {presence.mounted && (
        <Popover anchor={button.current} closing={presence.closing} width={220} role="menu" label="Export the review">
          <div className="menu-panel-in">
            <button type="button" role="menuitem" className="menu-item" onClick={pick(copy)}>
              <Icon name="copy" /> Copy as text
            </button>
            <button type="button" role="menuitem" className="menu-item" onClick={pick(() => saveFile(new Blob([markdown()], { type: "text/markdown" }), markdownFileName(name)))}>
              <Icon name="form" /> Download .md
            </button>
            <button type="button" role="menuitem" className="menu-item" onClick={pick(() => void printHtml(html()))}>
              <Icon name="form" /> Save as PDF
            </button>
          </div>
        </Popover>
      )}
    </span>
  );
}
