import { useMemo, useState, type CSSProperties } from "react";
import type { ActionView, Insights, PersonInsight } from "./generated/client";
import type { Analyze } from "./useAnalyze";
import { formatShare, type SpeakerStats, type TalkStats } from "./lib/stats";
import { assignedTo, emotionProfile, expressivenessLevel, standsOut, toneOf, type Tone } from "./lib/insights";
import { EMOTION_MODEL, WRITERS, pickWriter } from "./ai/insightsProtocol";
import { formatClock, formatWhen } from "./lib/transcript";
import { speakerColor } from "./lib/playback";
import { aiFailureNotice, CLOUD_AI_READY, getAnalyzeWith, setAnalyzeWith, type AnalyzeWith } from "./lib/analyzeWith";
import { BuyCreditsLink } from "./PlanCredits";
import { Callout, Icon } from "./ui";
import { useModelConsent, type MissingModels } from "./useModelConsent";
import "./people.css";

const TONE_NAMES: Record<Tone, string> = {
  enthusiastic: "Enthusiastic",
  positive: "Positive",
  neutral: "Neutral",
  curious: "Curious",
  concerned: "Concerned",
  frustrated: "Frustrated",
};

const EXPRESSIVENESS_NAMES = { low: "Low", medium: "Medium", high: "High" } as const;

const asTone =(t: string): Tone => (t in TONE_NAMES ? (t as Tone) : "neutral");

const PHASE_TEXT: Record<Analyze["phase"], string> = {
  idle: "",
  model: "Downloading the emotion model",
  classifying: "Reading the tone of every line",
  writing: "Writing profiles",
  saving: "Saving",
  done: "Done",
  error: "",
};

/** What each choice of model does with the transcript, as the Analyze card says it. */
const ENGINE_NOTE: Record<AnalyzeWith, string> = {
  local: `Runs on this laptop: an emotion model of about ${EMOTION_MODEL.sizeMb} MB is downloaded once, and the transcript stays here.`,
  cloud:
    "The meeting's transcript is sent to Cloud AI, where a model writes each person's insights, the summary and the action items. The results are saved in this workspace.",
};

/**
 * Who was in the meeting and how they came across: per person, the tone, the
 * strongest emotions, a profile, their key points and their action items.
 * Without saved insights it offers to work them out, with a local model or Cloud AI.
 */
export function PeopleCard({
  insights,
  stats,
  actions,
  displayName,
  canAnalyze,
  analyze,
  onSeek,
  modelsMissing,
}: {
  insights: Insights | null;
  stats: TalkStats;
  actions: ActionView[] | null;
  displayName: (label: string) => string;
  canAnalyze: boolean;
  analyze: Analyze;
  onSeek?: (ms: number) => void;
  /** Which models still need downloading (lib/storedModels.ts); a test passes its own. */
  modelsMissing?: MissingModels;
}) {
  const byLabel = useMemo(() => new Map((insights?.people ?? []).map((p) => [p.label, p])), [insights]);
  // People the stats know, then any the insights name that no longer speak.
  const people = useMemo(() => {
    const rows: { label: string; stats: SpeakerStats | null; insight: PersonInsight | null }[] = stats.speakers.map((s) => ({
      label: s.label,
      stats: s,
      insight: byLabel.get(s.label) ?? null,
    }));
    for (const p of insights?.people ?? []) if (!stats.speakers.some((s) => s.label === p.label)) rows.push({ label: p.label, stats: null, insight: p });
    return rows;
  }, [stats, insights, byLabel]);

  const busy = analyze.phase !== "idle" && analyze.phase !== "done" && analyze.phase !== "error";
  // Which model Analyze uses, kept per account in this browser.
  const [engine, setEngine] = useState<AnalyzeWith>(getAnalyzeWith);
  const choose = (next: AnalyzeWith) => {
    setEngine(next);
    setAnalyzeWith(next);
  };

  if (!people.length && !canAnalyze) return null;

  return (
    <section className="card people-card" aria-labelledby="people-title">
      <div className="card-head">
        <span className="section-icon violet" aria-hidden="true">
          <Icon name="users" size={14} />
        </span>
        <h2 id="people-title">People</h2>
        {insights && (
          <span className="dim people-updated">
            Updated {formatWhen(insights.updatedAt)}
            {insights.model ? ` · ${insights.model}` : ""}
          </span>
        )}
      </div>

      {!insights && !busy && (
        <p className="empty people-intro">
          See each person&rsquo;s tone, a short profile and the points they made.
          {!canAnalyze && " The meeting's recorder can analyze it."}
        </p>
      )}

      {canAnalyze && <AnalyzeControls analyze={analyze} again={!!insights} busy={busy} engine={engine} onEngine={choose} modelsMissing={modelsMissing} />}

      {people.length > 0 && <PeopleTabs people={people} stats={stats} actions={actions} displayName={displayName} onSeek={onSeek} />}
    </section>
  );
}

type Row = { label: string; stats: SpeakerStats | null; insight: PersonInsight | null };

/**
 * One person at a time: a tab per person (their colour and name), back and
 * next, and the chosen person's panel sliding in from the side it came from.
 * Every panel stays in the page (the others `hidden`), so search and tests
 * find each person's words.
 */
function PeopleTabs({
  people,
  stats,
  actions,
  displayName,
  onSeek,
}: {
  people: Row[];
  stats: TalkStats;
  actions: ActionView[] | null;
  displayName: (label: string) => string;
  onSeek?: (ms: number) => void;
}) {
  const [at, setAt] = useState(0);
  const [dir, setDir] = useState<1 | -1>(1);
  const current = Math.min(at, people.length - 1);
  const go = (i: number) => {
    const next = (i + people.length) % people.length;
    setDir(next >= current ? 1 : -1);
    setAt(next);
  };
  const colorOf = (label: string) => {
    const i = stats.speakers.findIndex((s) => s.label === label);
    return speakerColor(i < 0 ? 7 : i);
  };
  // Where each person stands out against the others in this meeting.
  const standout = useMemo(
    () => standsOut(people.flatMap((p) => (p.insight ? [{ label: p.label, emotions: p.insight.emotions, lines: p.stats?.lines ?? 0 }] : []))),
    [people],
  );
  return (
    <div className="people-tabs">
      <div className="ptabs-bar">
        <div className="ptabs" role="tablist" aria-label="People">
          {people.map((p, i) => (
            <button
              key={p.label}
              type="button"
              role="tab"
              id={`ptab-${i}`}
              aria-selected={i === current}
              aria-controls={`ppanel-${i}`}
              tabIndex={i === current ? 0 : -1}
              className={i === current ? "ptab active" : "ptab"}
              style={{ "--spk": colorOf(p.label) } as CSSProperties}
              onClick={() => go(i)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight") go(current + 1);
                if (e.key === "ArrowLeft") go(current - 1);
              }}
            >
              <span className="ptab-dot" aria-hidden="true" />
              <span className="ptab-name">{displayName(p.label)}</span>
              {p.stats && <span className="ptab-share">{formatShare(p.stats.share)}</span>}
            </button>
          ))}
        </div>
        {people.length > 1 && (
          <div className="ptabs-nav">
            <button type="button" className="icon-btn" aria-label="Previous person" onClick={() => go(current - 1)}>
              <Icon name="left" size={14} />
            </button>
            <span className="ptabs-count" aria-hidden="true">
              {current + 1}/{people.length}
            </span>
            <button type="button" className="icon-btn" aria-label="Next person" onClick={() => go(current + 1)}>
              <Icon name="right" size={14} />
            </button>
          </div>
        )}
      </div>
      <ul className="people-list">
        {people.map((p, i) => (
          <Person
            key={p.label}
            index={i}
            active={i === current}
            dir={dir}
            color={colorOf(p.label)}
            name={displayName(p.label)}
            label={p.label}
            stats={p.stats}
            insight={p.insight}
            standout={standout.get(p.label) ?? null}
            actions={(actions ?? []).filter((a) => assignedTo(a.assignee, displayName(p.label), p.label))}
            onSeek={onSeek}
          />
        ))}
      </ul>
    </div>
  );
}

function AnalyzeControls({
  analyze,
  again,
  busy,
  engine,
  onEngine,
  modelsMissing,
}: {
  analyze: Analyze;
  again: boolean;
  busy: boolean;
  engine: AnalyzeWith;
  onEngine: (engine: AnalyzeWith) => void;
  modelsMissing?: MissingModels;
}) {
  const [useLlm, setUseLlm] = useState(false);
  const consent = useModelConsent(modelsMissing);
  /** On this laptop, the models a run downloads are approved first; Cloud AI downloads nothing. */
  const start = async () => {
    const opts = { useLlm: engine === "local" && useLlm, engine };
    if (engine === "local") {
      const repos: string[] = [EMOTION_MODEL.repo];
      if (opts.useLlm && analyze.canWrite) repos.push(WRITERS[pickWriter((navigator as { deviceMemory?: number }).deviceMemory)].repo);
      if (!(await consent.confirm(repos))) return;
    }
    void analyze.run(opts);
  };
  const notice = analyze.phase === "error" && analyze.message ? aiFailureNotice(analyze.code) : null;
  if (busy) {
    const pct = Math.round(analyze.fraction * 100);
    const cloudAi = analyze.engine === "cloud";
    const text = cloudAi
      ? "Cloud AI is writing"
      : analyze.phase === "model"
        ? analyze.modelCached
          ? "Loading the emotion model"
          : `Downloading the emotion model (${EMOTION_MODEL.sizeMb} MB, once)`
        : PHASE_TEXT[analyze.phase];
    return (
      <div className="analyze-progress" role="status" aria-live="polite">
        <div className="analyze-progress-row">
          <span>
            {text}
            {analyze.phase !== "saving" && !cloudAi ? ` · ${pct}%` : "…"}
          </span>
          <button type="button" className="btn small ghost" onClick={analyze.cancel}>
            Cancel
          </button>
        </div>
        <div
          className="analyze-bar"
          role="progressbar"
          aria-label={text}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <span style={{ width: `${pct}%` }} />
        </div>
        {consent.dialog}
      </div>
    );
  }
  return (
    <>
      <div className="analyze-with">
        <span className="dim" id="analyze-with-label">
          Model
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby="analyze-with-label">
          {(["local", "cloud"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={engine === v}
              className={engine === v ? "active" : ""}
              disabled={v === "cloud" && !CLOUD_AI_READY}
              title={v === "cloud" && !CLOUD_AI_READY ? "Cloud AI is coming soon" : undefined}
              onClick={() => onEngine(v)}
            >
              <Icon name={v === "local" ? "monitor" : "sparkle"} size={12} /> {v === "local" ? "Local model" : "Cloud AI"}
              {v === "cloud" && !CLOUD_AI_READY && <span className="soon-tag">Coming soon</span>}
            </button>
          ))}
        </div>
      </div>
      <p className="dim analyze-note" data-testid="analyze-note">
        {ENGINE_NOTE[engine]}
      </p>
      <div className="analyze-controls">
        <button type="button" className={`btn small${again ? " ghost" : " primary"}`} onClick={() => void start()}>
          <Icon name="wave" size={14} /> {again ? "Re-analyze" : "Analyze"}
        </button>
        {engine === "local" && analyze.canWrite && (
          <label className="analyze-llm">
            <input type="checkbox" checked={useLlm} onChange={(e) => setUseLlm(e.target.checked)} />
            Write profiles with Smart notes model
          </label>
        )}
        {analyze.phase === "done" && !analyze.message && <span className="dim">Saved for everyone in the workspace.</span>}
        {analyze.message && !notice && (
          <span className={analyze.phase === "error" ? "err" : "dim"} role={analyze.phase === "error" ? "alert" : undefined}>
            {analyze.message}
          </span>
        )}
      </div>
      {analyze.message && notice && (
        <Callout
          title={notice.title}
          hint={
            <>
              {notice.hint} {notice.buyCredits && <BuyCreditsLink />}
            </>
          }
          role="alert"
        >
          {analyze.message}
        </Callout>
      )}
      {consent.dialog}
    </>
  );
}

function Person({
  index,
  active,
  dir,
  color,
  name,
  label,
  stats,
  insight,
  standout,
  actions,
  onSeek,
}: {
  index: number;
  active: boolean;
  dir: 1 | -1;
  color: string;
  name: string;
  label: string;
  stats: SpeakerStats | null;
  insight: PersonInsight | null;
  /** The tone where they stand out against the others, if any. */
  standout: Tone | null;
  actions: ActionView[];
  onSeek?: (ms: number) => void;
}) {
  const tone = insight ? asTone(insight.tone) : null;
  // Expressiveness apart from the mix: the mix is the non-neutral emotions only, renormalised.
  const feeling = emotionProfile(insight?.emotions ?? []);
  const emotions = feeling.mix.slice(0, 3);
  const expressive = feeling.expressiveness === null ? null : Math.round(feeling.expressiveness * 100);
  const level = feeling.expressiveness === null ? null : EXPRESSIVENESS_NAMES[expressivenessLevel(feeling.expressiveness)];
  const initial = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <li
      className={`person ${dir === 1 ? "from-right" : "from-left"}`}
      data-testid="person"
      role="tabpanel"
      id={`ppanel-${index}`}
      aria-labelledby={`ptab-${index}`}
      hidden={!active}
      style={{ "--spk": color } as CSSProperties}
    >
      <div className="person-head">
        <span className="person-avatar" aria-hidden="true">
          {initial}
        </span>
        <span className="person-name">
          <strong>{name}</strong>
          {name !== label && <span className="dim person-label">{label}</span>}
        </span>
        {tone && (
          <span className={`tone-badge tone-${tone}`} title="Tone">
            <span className="tone-dot" aria-hidden="true" />
            {TONE_NAMES[tone]}
          </span>
        )}
        {stats && (
          <span className="person-share dim" title="Share of talk time">
            {formatShare(stats.share)}
          </span>
        )}
      </div>

      {insight?.profile && <p className="person-profile">{insight.profile}</p>}

      {(expressive !== null || standout) && (
        <div className="person-emotion">
          {expressive !== null && (
            <div
              className="expressiveness"
              role="meter"
              aria-label="Expressiveness"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={expressive}
              aria-valuetext={`${level}, ${expressive}%`}
              title="How much of their speech carried any emotion rather than neutral"
              data-testid="expressiveness"
            >
              <span className="expressiveness-label">Expressiveness</span>
              <span className="expressiveness-track" aria-hidden="true">
                <span className="expressiveness-fill" style={{ width: `${Math.max(2, expressive)}%` }} />
              </span>
              <span className="expressiveness-value">
                {level} <span className="dim">{expressive}%</span>
              </span>
            </div>
          )}
          {standout && (
            <span className={`standout tone-${standout}`} data-testid="standout">
              <span className="tone-dot" aria-hidden="true" />
              More {TONE_NAMES[standout].toLowerCase()} than the others
            </span>
          )}
        </div>
      )}

      {emotions.length > 0 && (
        <ul className="emotion-bars" aria-label={`${name}'s emotion mix, besides neutral speech`}>
          {emotions.map((e, k) => (
            <li key={e.label} style={{ "--k": k } as CSSProperties}>
              <span className="emotion-label">{e.label}</span>
              <span className="emotion-track" aria-hidden="true">
                <span className={`emotion-fill tone-${toneOf(e.label)}`} style={{ width: `${Math.max(4, e.share * 100)}%` }} />
              </span>
              <span className="emotion-value dim">{Math.round(e.share * 100)}%</span>
            </li>
          ))}
        </ul>
      )}

      <div className="person-grid">
      {insight && insight.keyPoints.length > 0 && (
        <div className="person-section">
          <h3>Key points</h3>
          <ul className="key-points">
            {insight.keyPoints.map((k, i) => (
              <li key={i}>{k}</li>
            ))}
          </ul>
        </div>
      )}

      {actions.length > 0 && (
        <div className="person-section">
          <h3>Action items</h3>
          <ul className="person-actions">
            {actions.map((a) => (
              <li key={a.id} className={a.done ? "done" : undefined}>
                <Icon name={a.done ? "check" : "list"} size={14} />
                <span>{a.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      </div>

      {stats && onSeek && (
        <button type="button" className="btn small ghost person-jump" onClick={() => onSeek(stats.firstMs)}>
          <Icon name="right" size={14} /> First spoke at {formatClock(stats.firstMs)}
        </button>
      )}
    </li>
  );
}
