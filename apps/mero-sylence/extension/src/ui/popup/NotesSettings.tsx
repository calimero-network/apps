import { useId, useState } from "react";
import { sizeLabel } from "../../lib/format";
import { CLOUD_AI_READY, KEYS, usesCloudAi, type RecorderStatus, type Settings } from "../../lib/messages";
import {
  NOTES_MODELS,
  notesModelFor,
  type NotesModelId,
  type NotesSetting,
} from "../../lib/notes";
import { write } from "../../lib/storage";
import type { Capabilities } from "../../lib/tiers";
import { useStored } from "../hooks";
import { AlertIcon, CheckIcon, ChevronDownIcon, DownloadIcon } from "../icons";
import { ask } from "../rpc";

const CHOICES: {
  id: NotesSetting;
  name: string;
  meta: (caps: Capabilities | null) => string;
  size?: number;
}[] = [
  {
    id: "auto",
    name: "Automatic",
    meta: (caps) => {
      const m = caps ? notesModelFor("auto", caps) : null;
      return m
        ? `${NOTES_MODELS[m].name} on this laptop`
        : "The best model this laptop runs";
    },
  },
  {
    id: "better",
    name: NOTES_MODELS.better.name,
    meta: () => NOTES_MODELS.better.blurb,
    size: NOTES_MODELS.better.sizeMb,
  },
  {
    id: "small",
    name: NOTES_MODELS.small.name,
    meta: () => NOTES_MODELS.small.blurb,
    size: NOTES_MODELS.small.sizeMb,
  },
];

/** The current choice in one line: "Automatic · Qwen2.5 1.5B on this laptop", "Qwen2.5 0.5B · 483 MB". */
function choiceSummary(
  setting: NotesSetting,
  caps: Capabilities | null,
): string {
  const c = CHOICES.find((x) => x.id === setting) ?? CHOICES[0]!;
  return c.size !== undefined
    ? `${c.name} · ${sizeLabel(c.size)}`
    : `${c.name} · ${c.meta(caps)}`;
}

/**
 * Experimental: Smart notes, as one card. Off by default; when turned on, the
 * card's disclosure opens which model writes the summary and action items,
 * whether this browser can run one (WebGPU), and the one-time download.
 */
export function NotesSettings({
  settings,
  caps,
  noCredits = false,
}: {
  settings: Settings;
  caps: Capabilities | null;
  /** Cloud AI credits on and none left: Cloud AI can't be picked. */
  noCredits?: boolean;
}) {
  const status = useStored<RecorderStatus>("session", KEYS.status);
  const save = (s: Partial<Settings>) =>
    write("local", KEYS.settings, { ...settings, ...s });
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const noGpu = caps !== null && !caps.webgpu;
  const model: NotesModelId | null = caps
    ? notesModelFor(settings.notesModel, caps)
    : null;
  const progress =
    status?.phase !== "notes" &&
    status?.notes?.step === "download" &&
    status.notes.model === model
      ? status.notes
      : null;
  const downloaded =
    !!model &&
    ((caps?.cachedNotes ?? []).includes(model) ||
      (progress?.fraction ?? 0) >= 1);
  const downloading = !!progress && progress.fraction < 1;
  const on = settings.smartNotes;
  const cloudAi = usesCloudAi(settings);
  const stateLabel =
    cloudAi || !model
      ? null
      : downloaded
        ? "Downloaded"
        : downloading
          ? `${Math.round(progress.fraction * 100)}%`
          : "Not downloaded";

  return (
    <section className="stack" aria-labelledby="notes-title" style={{ gap: 8 }}>
      <div className="section-head">
        <h2 id="notes-title" className="label">
          Experimental
        </h2>
      </div>
      <div className="list notes-card" data-testid="notes-card">
        <div className="row" style={{ cursor: "default" }}>
          <span className="grow">
            <span className="name">
              Smart notes and summary <span className="tag">Beta</span>
            </span>
            <span className="meta">
              After each meeting an AI model on this laptop writes a summary
              and the action items. It can get things wrong; check them on the
              meeting page.
            </span>
          </span>
          <button
            className="switch"
            role="switch"
            aria-checked={on}
            aria-label="Smart notes and summary"
            onClick={() =>
              void save({
                smartNotes: !on,
                notesModel:
                  settings.notesModel === "off" ? "auto" : settings.notesModel,
              })
            }
          />
        </div>

        {on && noGpu && !cloudAi && (
          <div className="notes-note" role="status">
            <AlertIcon size={14} />
            <span className="grow">
              This browser doesn't offer WebGPU, so action items come from
              phrases said in the call.
            </span>
          </div>
        )}

        {on && (
          <button
            type="button"
            className="row notes-disclosure"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((o) => !o)}
          >
            <span className="grow">
              <span className="notes-eyebrow">Model</span>
              <span className="notes-summary" data-testid="notes-summary">
                {cloudAi
                  ? "Cloud AI · nothing to download"
                  : choiceSummary(settings.notesModel, caps)}
              </span>
            </span>
            {stateLabel && (
              <span className={`end notes-state${downloaded ? " ok" : ""}`}>
                {downloaded && <CheckIcon size={12} />}
                {stateLabel}
              </span>
            )}
            <ChevronDownIcon size={16} className="notes-chevron" />
          </button>
        )}

        {on && open && (
          <div id={panelId} className="notes-panel">
            <div
              className="segmented"
              role="radiogroup"
              aria-label="Who writes Smart notes"
            >
              <button
                type="button"
                role="radio"
                aria-checked={!cloudAi}
                onClick={() => void save({ notesEngine: "local" })}
              >
                This laptop
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={cloudAi}
                disabled={!CLOUD_AI_READY || (noCredits && !cloudAi)}
                title={CLOUD_AI_READY ? undefined : "Cloud AI is coming soon"}
                aria-describedby={noCredits ? `${panelId}-credits` : undefined}
                onClick={() => void save({ notesEngine: "cloud" })}
              >
                <span className="seg-label">Cloud AI</span>
                {!CLOUD_AI_READY && <span className="soon-tag">Coming soon</span>}
              </button>
            </div>
            {noCredits && (
              <p className="small muted" id={`${panelId}-credits`} data-testid="notes-no-credits">
                No Cloud AI credits left, so Cloud AI doesn't run. Buy credits
                under Plan above, or use This laptop: it's free.
              </p>
            )}
            {cloudAi ? (
              <p className="small muted" data-testid="notes-cloud">
                After Stop, your workspace sends the transcript to Cloud AI,
                which writes the summary and action items. Nothing is
                downloaded to this laptop. Your organization's owner must
                approve Cloud AI for Sylence (Calimero Cloud: Apps →
                Sylence → Settings → Outbound hosts).
              </p>
            ) : (
              <>
                <div role="radiogroup" aria-label="Smart notes model">
                  {CHOICES.map((c) => {
                    const unavailable = noGpu && c.id !== "off";
                    return (
                      <button
                        key={c.id}
                        className="row tier"
                        role="radio"
                        aria-checked={settings.notesModel === c.id}
                        aria-disabled={unavailable}
                        disabled={unavailable}
                        onClick={() => void save({ notesModel: c.id })}
                      >
                        <span className="grow">
                          <span className="name">{c.name}</span>
                          <span className="meta">{c.meta(caps)}</span>
                        </span>
                        {c.size !== undefined && (
                          <span className="end">{sizeLabel(c.size)}</span>
                        )}
                        <span className="tick">
                          {settings.notesModel === c.id ? (
                            <CheckIcon size={16} />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {model && (
                  <div className="notes-download" data-testid="notes-download">
                    {downloaded ? (
                      <span className="hstack small">
                        <CheckIcon size={14} />
                        <span className="grow">
                          {NOTES_MODELS[model].name} is downloaded (
                          {sizeLabel(NOTES_MODELS[model].sizeMb)})
                        </span>
                      </span>
                    ) : downloading ? (
                      <div className="stack" style={{ gap: 6 }}>
                        <span className="small muted">
                          Downloading {NOTES_MODELS[model].name} ·{" "}
                          {Math.round(progress.fraction * 100)}% of{" "}
                          {sizeLabel(NOTES_MODELS[model].sizeMb)}
                        </span>
                        <div
                          className="progress"
                          role="progressbar"
                          aria-valuenow={Math.round(progress.fraction * 100)}
                          aria-label="Download"
                        >
                          <span
                            style={{ width: `${progress.fraction * 100}%` }}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="hstack">
                        <span className="grow small muted">
                          Downloads once, the first time it is used, or now.
                        </span>
                        <button
                          className="btn sm"
                          onClick={() =>
                            void ask({ type: "preloadNotes", model })
                          }
                        >
                          <DownloadIcon size={13} />{" "}
                          {sizeLabel(NOTES_MODELS[model].sizeMb)}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
