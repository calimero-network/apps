import type { RecorderStatus } from "../../lib/messages";
import { TIERS } from "../../lib/tiers";
import { NOTES_MODELS } from "../../lib/notes";
import { clock, useCaps, useElapsed, useLevels } from "../hooks";
import { loadingLabel } from "../modelLabels";
import { ChipIcon, PanelIcon, Spinner, StopIcon, UsersIcon } from "../icons";
import { sizeLabel, whoLabel } from "../../lib/format";
import { PLATFORM_NAMES } from "../../lib/platform";
import { ask } from "../rpc";

function Meter({ value, who }: { value: number; who: "you" | "others" }) {
  // Speech sits around 0.02–0.2 RMS; a square root spreads it over the bar.
  const pct = Math.min(100, Math.round(Math.sqrt(Math.min(1, value * 4)) * 100));
  return (
    <div className={`meter ${who}`} role="meter" aria-label={who === "you" ? "You" : "Others"} aria-valuenow={pct}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Recording({ status, tabId }: { status: RecorderStatus; tabId: number | null }) {
  const elapsed = useElapsed(status.meeting?.startedAt);
  const levels = useLevels();
  const tier = status.tier ? TIERS[status.tier] : null;
  // Read once per model, not on every status tick: whether its files are already on the laptop.
  const caps = useCaps(status.tier ?? null);
  // Until that is known it says "Loading": never "Downloading" for files already here.
  const cached = !caps || (!!status.tier && !!caps.cached?.includes(status.tier));
  const openPanel = () => {
    if (tabId !== null) void chrome.sidePanel.open({ tabId });
  };
  if (status.phase === "notes") return <WritingNotes status={status} />;
  if (status.phase === "improving") return <Improving status={status} />;
  const label =
    status.phase === "starting"
      ? "Starting…"
      : status.phase === "stopping"
        ? status.savingAudio
          ? "Saving the recording to your workspace…"
          : "Finishing the transcript…"
        : status.phase === "loading-model"
          ? "Recording · preparing the model"
          : "Recording";

  return (
    <main className="body">
      <section className="card stack" style={{ gap: 16, padding: 16 }}>
        <div className="stack" style={{ gap: 6 }}>
          <span className="hstack small muted">
            {status.phase === "stopping" || status.phase === "starting" ? (
              <Spinner size={12} />
            ) : (
              <span className="rec-dot" aria-hidden="true" />
            )}
            {label}
          </span>
          <span className="timer" aria-live="off">
            {clock(elapsed)}
          </span>
          <span className="strong truncate">{status.meeting?.title}</span>
        </div>
        <hr className="divider" />
        <div className="meters">
          <span className="who you">You</span>
          <Meter value={levels.you} who="you" />
          <span className="who">Others</span>
          <Meter value={levels.others} who="others" />
        </div>
        {status.speakers?.via && (
          <span className="small muted hstack" style={{ gap: 6 }} data-testid="speaker-source">
            <UsersIcon size={13} /> Names from {status.meeting ? PLATFORM_NAMES[status.meeting.platform] : "the call"}
            {status.speakers.participants > 1 ? ` · ${status.speakers.participants} people` : ""}
          </span>
        )}
        {status.model && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="small muted" data-testid="model-progress">
              {loadingLabel(tier?.name ?? "the speech model", status.model.fraction, cached)} — speech is kept until it&apos;s ready
            </span>
            <div className="progress">
              <span style={{ width: `${status.model.fraction * 100}%` }} />
            </div>
          </div>
        )}
      </section>

      <section className="stack" aria-label="Latest lines" aria-live="polite" style={{ gap: 8, padding: "0 4px" }}>
        <span className="label">Latest</span>
        {status.lines.length === 0 ? (
          <p className="small muted">Lines appear here a few seconds after they are spoken.</p>
        ) : (
          <div className="lines">
            {status.lines.slice(-3).map((l, i) => (
              <div className="line" key={`${l.startMs}-${i}`}>
                <span className={`who ${l.speaker} truncate`} title={whoLabel(l)}>
                  {whoLabel(l)}
                </span>
                <span>{l.text}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {status.callEnded && status.phase !== "stopping" && (
        <div className="banner call-ended" role="alert" data-testid="call-ended">
          <span className="grow">
            <strong>The call seems to have ended.</strong> Stop and save the recording?
          </span>
          <span className="hstack" style={{ gap: 8 }}>
            <button className="btn primary sm" onClick={() => void ask({ type: "stop" })}>
              <StopIcon size={12} /> Stop and save
            </button>
            <button className="btn sm" onClick={() => void ask({ type: "keepRecording" })}>
              Keep recording
            </button>
          </span>
        </div>
      )}
      {status.cloudStopped && status.phase !== "stopping" && (
        <div className="banner cloud-stopped" role="alert" data-testid="cloud-stopped">
          <span>
            <strong>Cloud AI stopped transcribing this call.</strong> {status.cloudStopped} Transcribe the rest on this
            laptop? A small speech model downloads once if it isn&apos;t here yet ({sizeLabel(TIERS.ultralight.sizeMb)}).
          </span>
          <button className="btn primary sm" style={{ alignSelf: "flex-start" }} onClick={() => void ask({ type: "useLaptopSpeech" })}>
            <ChipIcon size={12} /> Use this laptop
          </button>
        </div>
      )}
      {status.notice && <div className="banner">{status.notice}</div>}
      {status.uploadError && <div className="banner">Saving is retrying: {status.uploadError}</div>}

      <div className="stack" style={{ marginTop: "auto", gap: 12 }}>
        <div className="hstack">
          <button className="btn lg grow" onClick={openPanel} disabled={tabId === null}>
            <PanelIcon size={15} /> Live transcript
          </button>
          <button
            className="btn primary lg grow"
            onClick={() => void ask({ type: "stop" })}
            disabled={status.phase === "stopping" || status.phase === "starting"}
          >
            <StopIcon size={14} /> Stop
          </button>
        </div>
        <p className="foot">
          {status.engine === "cloud" ? "Cloud AI · live" : tier ? `${tier.name} · on this laptop` : ""}
          {status.pending > 0 ? ` · ${status.pending} lines saving` : ""}
        </p>
      </div>
    </main>
  );
}

/** After Stop: the best model goes over the whole recording again. */
function Improving({ status }: { status: RecorderStatus }) {
  const p = status.improve;
  const pct = p ? Math.round(p.fraction * 100) : 0;
  const best = TIERS.best;
  // The second pass only runs once the big model is downloaded: its "download" step reads the cache.
  const caps = useCaps(p?.step ?? null);
  const downloading = p?.step === "download" && !!caps && !caps.cached?.includes("best");
  return (
    <main className="body">
      <section className="card stack" style={{ gap: 12, padding: 16 }} aria-live="polite">
        <span className="hstack small muted">
          <Spinner size={12} />
          {p?.step === "download" ? (downloading ? "Downloading the speech model" : "Loading the speech model…") : "Improving the transcript"}
        </span>
        <span className="strong truncate">{status.meeting?.title}</span>
        <div className="progress" role="progressbar" aria-valuenow={pct} aria-label="Improving the transcript">
          <span style={{ width: `${pct}%` }} />
        </div>
        <span className="small muted">
          {best.name} on this laptop
          {downloading ? ` · ${pct}% of ${Math.round(best.sizeMb)} MB, once` : ""}. The live transcript is saved;
          keep the browser open until this finishes.
        </span>
      </section>
    </main>
  );
}

/** After the transcript: the model on this laptop writes the summary and action items. */
function WritingNotes({ status }: { status: RecorderStatus }) {
  const n = status.notes;
  const model = n ? NOTES_MODELS[n.model] : null;
  const pct = n ? Math.round(n.fraction * 100) : 0;
  const caps = useCaps(n?.step ?? null);
  const downloading = n?.step === "download" && !!caps && !caps.cachedNotes?.includes(n.model);
  return (
    <main className="body">
      <section className="card stack" style={{ gap: 12, padding: 16 }} aria-live="polite">
        <span className="hstack small muted">
          <Spinner size={12} />
          {n?.step === "download" ? (downloading ? "Downloading the notes model" : "Loading the notes model…") : "Writing the summary and action items"}
        </span>
        <span className="strong truncate">{status.meeting?.title}</span>
        <div className="progress" role="progressbar" aria-valuenow={pct} aria-label="Notes">
          <span style={{ width: `${pct}%` }} />
        </div>
        <span className="small muted">
          {model ? `${model.name} on this laptop` : "On this laptop"}
          {downloading ? ` · ${pct}% of ${model ? Math.round(model.sizeMb) : "?"} MB, once` : ""}. The transcript is
          saved; you can close this.
        </span>
      </section>
    </main>
  );
}
