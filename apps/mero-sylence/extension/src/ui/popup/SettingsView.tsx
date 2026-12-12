import { useState, type CSSProperties } from "react";
import { readLog } from "../../lib/diagnostics";
import { validOverride } from "../../lib/format";
import { CLOUD_AI_READY, KEYS, usesCloudAi, type AiEngine, type AuthState, type Settings } from "../../lib/messages";
import { write } from "../../lib/storage";
import { LANGUAGES, TIERS, TIER_ORDER, canImproveAfterCall, tierBlock, type TierId } from "../../lib/tiers";
import { useCaps } from "../hooks";
import { NotesSettings } from "./NotesSettings";
import { PlanCard, useAccountPlan } from "./PlanCard";
import { BILLING_ENABLED, accountPlan, type AccountPlan } from "../../lib/billing";
import { StoredModels } from "./StoredModels";
import { PACKAGE } from "../../lib/appHost";
import { REGISTRY } from "../../lib/cloud";
import { BackIcon, CheckIcon, ExternalIcon, Mark, SignOutIcon } from "../icons";
import { ask } from "../rpc";

/** Sylence's page on the build's Calimero App Registry (the registry's per-package page, as the publish workflow links it). */
export const REGISTRY_URL = `${REGISTRY}/apps/${PACKAGE}`;

export function SettingsView({
  auth,
  settings,
  onBack,
  billing = BILLING_ENABLED,
  loadPlan = accountPlan,
}: {
  auth: AuthState | null;
  settings: Settings;
  onBack: () => void;
  /** Cloud AI credits (`VITE_SYLENCE_BILLING`): the Plan card, and Cloud AI only with credits. */
  billing?: boolean;
  loadPlan?: (auth: AuthState) => Promise<AccountPlan>;
}) {
  // Read again after a model is removed here, so the switches below follow.
  const [removed, setRemoved] = useState(0);
  const caps = useCaps(removed);
  const save = (s: Partial<Settings>) => write("local", KEYS.settings, { ...settings, ...s });
  const [override, setOverride] = useState(settings.pageOverride);
  const developer = settings.developer ?? !!settings.pageOverride;
  const toggleAnnounce = () => void save({ announceRecording: !settings.announceRecording });
  const overrideOk = validOverride(override);
  // The second pass runs the 1.5 GB model: only where it is allowed and already downloaded.
  const improveOk = canImproveAfterCall(caps);
  const improveWhy = !caps
    ? "Checking this laptop…"
    : tierBlock("best", caps)
      ? `Off on this laptop. ${tierBlock("best", caps)}`
      : "Unlocks once Whisper large-v3 turbo is downloaded (Speech model, on the record screen).";
  /** Cloud AI runs the calls (transcription, notes): no model on this laptop. */
  const cloudSpeech = usesCloudAi(settings);
  // Action items come from the transcript, so a speech model must be on the laptop (or Cloud AI transcribes).
  const actionsOk = cloudSpeech || !!caps?.cached?.length;
  // Nothing to read or buy while Cloud AI is coming soon.
  const plan = useAccountPlan(auth, billing && CLOUD_AI_READY, loadPlan);
  // A balance that can't be read leaves Cloud AI as it is: the server decides.
  const noCredits = billing && !!auth && plan.plan !== null && plan.plan.credits <= 0;

  return (
    <main className="body">
      <div className="hstack" style={{ marginLeft: -6 }}>
        <button className="icon-btn" aria-label="Back" onClick={onBack}>
          <BackIcon size={16} />
        </button>
        <h1 className="title" style={{ fontSize: 15 }}>
          Settings
        </h1>
      </div>

      <div className="card about" data-testid="about">
        <Mark size={32} />
        <div className="grow">
          <div className="about-name">
            Sylence <span className="about-version">{chrome.runtime.getManifest().version}</span>
          </div>
          <div className="about-links">
            {auth?.page && (
              <button
                type="button"
                className="btn link"
                onClick={() => void ask({ type: "openWebApp", appId: auth.workspace?.appId }).catch(() => undefined)}
              >
                Open Sylence <ExternalIcon size={12} />
              </button>
            )}
            <a className="btn link" href={REGISTRY_URL} target="_blank" rel="noreferrer">
              View on App Registry <ExternalIcon size={12} />
            </a>
          </div>
        </div>
      </div>

      <EngineChoice cloud={cloudSpeech} noCredits={noCredits} onChange={(engine) => void save({ engine })} />

      <div className="list">
        {!cloudSpeech && (
          <div className="row" style={{ cursor: "default" }}>
            <label className="grow strong" htmlFor="model">
              Speech model
            </label>
            <select
              id="model"
              className="select"
              style={{ width: 168 }}
              value={settings.tier}
              onChange={(e) => void save({ tier: e.target.value as TierId | "auto" })}
            >
              <option value="auto">Automatic</option>
              {TIER_ORDER.map((id) => (
                <option key={id} value={id}>
                  {TIERS[id].name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="row" style={{ cursor: "default" }}>
          <label className="grow strong" htmlFor="lang">
            Spoken language
          </label>
          <select
            id="lang"
            className="select"
            style={{ width: 168 }}
            value={settings.language}
            onChange={(e) => void save({ language: e.target.value })}
          >
            {LANGUAGES.map((l) => (
              <option key={l.code || "auto"} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
        <div className="row" style={{ cursor: "default" }}>
          <span className="grow">
            <span className="name">Transcribe my microphone</span>
            <span className="meta">Your words are labelled with your name, or “You”.</span>
          </span>
          <button
            className="switch"
            role="switch"
            aria-checked={settings.mic}
            aria-label="Transcribe my microphone"
            onClick={() => void save({ mic: !settings.mic })}
          />
        </div>
        <div className="row" style={{ cursor: "default" }}>
          <span className="grow">
            <span className="name">Speaker names</span>
            <span className="meta">Names each line after who was talking in Meet, Zoom or Teams.</span>
          </span>
          <button
            className="switch"
            role="switch"
            aria-checked={settings.speakerNames}
            aria-label="Speaker names"
            onClick={() => void save({ speakerNames: !settings.speakerNames })}
          />
        </div>
        {/* Out of developer mode it stays in sight while on: it still posts on every start. */}
        {!developer && settings.announceRecording && <AnnounceSwitch on onToggle={toggleAnnounce} />}
        {/* The cleanup pass runs on this laptop: Cloud AI's transcript is already final. */}
        {!cloudSpeech && (
          <div className="row" style={{ cursor: "default" }}>
            <span className="grow">
              <span className="name">Improve the transcript after the call</span>
              <span className="meta">
                {improveOk
                  ? "When you stop, Whisper large-v3 turbo goes over the whole recording again and replaces the live lines. The audio stays on this laptop and is deleted after."
                  : improveWhy}
              </span>
            </span>
            <button
              className="switch"
              role="switch"
              aria-checked={improveOk && settings.improveAfterCall}
              aria-label="Improve the transcript after the call"
              disabled={!improveOk}
              onClick={() => void save({ improveAfterCall: !settings.improveAfterCall })}
            />
          </div>
        )}
        <div className="row" style={{ cursor: "default" }}>
          <span className="grow">
            <span className="name">Find action items</span>
            <span className="meta">
              {actionsOk
                ? "From phrases like “I’ll…”, “can you…”, “we need to…”, added when the meeting ends. Smart notes (Experimental) finds more. Off here, you can still find them later on the meeting's page."
                : "Unlocks once a speech model is downloaded. You can also find them later on the meeting's page."}
            </span>
          </span>
          <button
            className="switch"
            role="switch"
            aria-checked={actionsOk && settings.autoActions}
            aria-label="Find action items"
            disabled={!actionsOk}
            onClick={() => void save({ autoActions: !settings.autoActions })}
          />
        </div>
      </div>

      {billing && auth && <PlanCard plan={plan.plan} error={plan.error} canOpen={!!auth.page} />}

      <NotesSettings settings={settings} caps={caps} />

      <StoredModels onChanged={() => setRemoved((n) => n + 1)} />

      {developer && (
        <div className="card stack" style={{ gap: 16 }} data-testid="developer">
          <AnnounceSwitch on={settings.announceRecording} onToggle={toggleAnnounce} style={{ padding: 0 }} />
          <hr className="divider" />
          <div className="field">
            <label htmlFor="override">Sign-in page</label>
            <input
              id="override"
              className="input"
              placeholder="Calimero Cloud (default)"
              value={override}
              onChange={(e) => setOverride(e.target.value)}
              onBlur={() => {
                if (overrideOk) void save({ pageOverride: override.trim() });
              }}
              aria-invalid={!overrideOk}
            />
            <span className="small muted">
              {overrideOk
                ? "For development, e.g. http://localhost:5173. Sign in again after changing it."
                : "Use an https:// address, or http://localhost."}
            </span>
          </div>
          <hr className="divider" />
          <Diagnostics />
        </div>
      )}

      {auth && (
        <button className="btn block lg" style={{ marginTop: "auto" }} onClick={() => void ask({ type: "signOut" })}>
          <SignOutIcon size={14} /> Log out
        </button>
      )}
      <label className="dev-toggle">
        <span>Developer mode</span>
        <button
          className="switch sm"
          role="switch"
          aria-checked={developer}
          aria-label="Developer mode"
          onClick={() => void save({ developer: !developer, ...(developer ? { pageOverride: "" } : {}) })}
        />
      </label>
    </main>
  );
}

const ENGINES: { id: AiEngine; name: string; meta: string }[] = [
  {
    id: "local",
    name: "This laptop",
    meta: "Transcription, the cleanup pass and notes all run on this laptop. Nothing leaves it.",
  },
  {
    id: "cloud",
    name: "Cloud AI",
    meta: "Transcription, the cleanup pass and notes all run with Cloud AI. Nothing to download.",
  },
];

/**
 * Where AI runs: one choice for every step of a call (transcription, the
 * cleanup pass, Smart notes). Cloud AI is greyed and says "Coming soon" while
 * the build doesn't offer it, and can't be picked with no Cloud AI calls left.
 */
function EngineChoice({ cloud, noCredits, onChange }: { cloud: boolean; noCredits: boolean; onChange: (engine: AiEngine) => void }) {
  return (
    <section className="stack" aria-labelledby="engine-title" style={{ gap: 8 }}>
      <div className="section-head">
        <h2 id="engine-title" className="label">
          Where AI runs
        </h2>
      </div>
      <div className="list" role="radiogroup" aria-labelledby="engine-title" data-testid="engine">
        {ENGINES.map((e) => {
          const checked = (e.id === "cloud") === cloud;
          const off = e.id === "cloud" && (!CLOUD_AI_READY || (noCredits && !cloud));
          return (
            <button
              key={e.id}
              type="button"
              className="row tier"
              role="radio"
              aria-checked={checked}
              aria-disabled={off}
              disabled={off}
              title={e.id === "cloud" && !CLOUD_AI_READY ? "Cloud AI is coming soon" : undefined}
              data-testid={`engine-${e.id}`}
              onClick={() => onChange(e.id)}
            >
              <span className="grow">
                <span className="name">
                  {e.name} {e.id === "cloud" && !CLOUD_AI_READY && <span className="soon-tag">Coming soon</span>}
                </span>
                <span className="meta">{e.meta}</span>
              </span>
              <span className="tick">{checked ? <CheckIcon size={16} /> : null}</span>
            </button>
          );
        })}
      </div>
      {noCredits && (
        <p className="small muted" data-testid="engine-no-credits">
          No Cloud AI calls left, so Cloud AI doesn't run. Buy more under Plan below, or use This laptop: it's free.
        </p>
      )}
    </section>
  );
}

/** "Tell the call it’s recorded": a note in the call's chat on every start while on. */
function AnnounceSwitch({ on, onToggle, style }: { on: boolean; onToggle: () => void; style?: CSSProperties }) {
  return (
    <div className="row" style={{ cursor: "default", ...style }}>
      <span className="grow">
        <span className="name">Tell the call it’s recorded</span>
        <span className="meta">Posts a short note in the Meet, Zoom or Teams chat every time you start recording.</span>
      </span>
      <button className="switch" role="switch" aria-checked={on} aria-label="Tell the call it’s recorded" onClick={onToggle} />
    </div>
  );
}

/** Copies the recorder's log (steps, models, errors; no transcript or session) for a bug report. */
function Diagnostics() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async () => {
    const lines = await readLog();
    const text = [`Sylence ${chrome.runtime.getManifest().version} on ${navigator.userAgent}`, ...lines].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(lines.length ? `Copied ${lines.length} lines.` : "Nothing logged yet in this browser session.");
    } catch {
      setCopied("Could not copy. Open the service worker's console instead.");
    }
  };
  return (
    <div className="field">
      <span className="field-label">Diagnostics</span>
      <span className="small muted">
        {copied ?? "Steps, models and errors from this browser session. No transcript text or sign-in data."}
      </span>
      <button className="btn sm" style={{ alignSelf: "flex-start" }} onClick={() => void copy()}>
        Copy diagnostics
      </button>
    </div>
  );
}
