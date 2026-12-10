import { useState } from "react";
import { KEYS, transcribesWithCloud, type AuthState, type RecorderStatus, type Settings } from "../../lib/messages";
import { PLATFORM_NAMES, detectPlatform, isInCall, meetingTitle } from "../../lib/platform";
import { write } from "../../lib/storage";
import { TIERS, resolveTier } from "../../lib/tiers";
import { sizeLabel } from "../../lib/format";
import { useCaps, useMicAllowed, type ActiveTab } from "../hooks";
import { AlertIcon, ChevronRightIcon, ChipIcon, CloudIcon, DownloadIcon, ExternalIcon, LockIcon, MicIcon, MicOffIcon, Spinner, VideoIcon } from "../icons";
import { ask } from "../rpc";
import { ModelSheet } from "./ModelSheet";
import { UnsavedCalls } from "./Unsaved";

export function Ready({
  auth,
  settings,
  status,
  tab,
  onWorkspaces,
}: {
  auth: AuthState;
  settings: Settings;
  status: RecorderStatus;
  tab: ActiveTab | null;
  onWorkspaces: () => void;
}) {
  // Read again once a download finishes, so Record unlocks by itself.
  const [removed, setRemoved] = useState(0);
  const caps = useCaps(`${status.phase}:${status.model ? "loading" : "idle"}:${removed}`);
  const micAllowed = useMicAllowed();
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (sheet) return <ModelSheet settings={settings} caps={caps} status={status} onBack={() => setSheet(false)} onRemoved={() => setRemoved((n) => n + 1)} />;

  const platform = detectPlatform(tab?.url);
  const inCall = isInCall(tab?.url);
  const recordable = !!tab && /^https?:/.test(tab.url);
  /** Cloud AI transcribes the call live: no speech model, nothing to download. */
  const cloudSpeech = transcribesWithCloud(settings);
  const tier = caps && !cloudSpeech ? resolveTier(settings.tier, caps, settings.language) : null;
  /** The model this recording would use is on the laptop: nothing is downloaded mid-call. */
  const modelReady = cloudSpeech || (!!tier && !!caps?.cached?.includes(tier));
  const downloading = status.phase === "idle" && !!status.model;
  /** With the mic on, its permission must be granted first. */
  const micBlocked = settings.mic && micAllowed !== true;
  const canRecord = recordable && !busy && modelReady && !micBlocked;
  const save = (s: Partial<Settings>) => write("local", KEYS.settings, { ...settings, ...s });

  const start = async () => {
    if (!tab) return;
    setBusy(true);
    setError(null);
    try {
      await ask({ type: "start", tabId: tab.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const allowMic = () => void chrome.tabs.create({ url: chrome.runtime.getURL("permission.html") });
  const shown = error ?? status.error;

  return (
    <main className="body">
      <section className="card stack" style={{ gap: 12 }} aria-label="This tab">
        <div className="tab-card">
          <span className="tile">
            <VideoIcon size={18} />
          </span>
          <span className="grow">
            <span className="strong truncate">{recordable ? meetingTitle(tab?.title, platform) : "Nothing to record here"}</span>
            <span className="small muted truncate">
              {inCall
                ? `${PLATFORM_NAMES[platform]} · in a call`
                : platform !== "other"
                  ? `${PLATFORM_NAMES[platform]} · join the call, then record`
                  : recordable
                    ? "Not a meeting tab — Record captures its sound"
                    : "Open your call's tab, then open Sylence"}
            </span>
          </span>
        </div>
        {!cloudSpeech && (!caps || !tier) ? (
          <p className="small muted hstack" style={{ gap: 8 }} data-testid="checking">
            <Spinner size={13} /> Checking this laptop…
          </p>
        ) : !modelReady && tier ? (
          <div className="need" data-testid="need-model">
            <p className="strong">Download the speech model first</p>
            <p className="small muted">
              {TIERS[tier].name} runs on this laptop and transcribes the call. It downloads once ({sizeLabel(TIERS[tier].sizeMb)}),
              then Record appears here.
            </p>
            {downloading && status.model ? (
              <div className="progress" role="progressbar" aria-valuenow={Math.round(status.model.fraction * 100)}>
                <span style={{ width: `${status.model.fraction * 100}%` }} />
              </div>
            ) : (
              <button className="btn primary block" onClick={() => void ask({ type: "preload", tier })}>
                <DownloadIcon size={14} /> Download {TIERS[tier].name}
              </button>
            )}
          </div>
        ) : micBlocked ? (
          <div className="need" data-testid="need-mic">
            <p className="strong">Allow the microphone</p>
            {micAllowed === null ? (
              <p className="small muted hstack" style={{ gap: 8 }}>
                <Spinner size={13} /> Checking the microphone…
              </p>
            ) : (
              <>
                <p className="small muted">Sylence needs it to transcribe what you say. Chrome asks once, in a new tab.</p>
                <button className="btn primary block" onClick={allowMic}>
                  <MicIcon size={14} /> Allow microphone
                </button>
                <button className="btn link" onClick={() => void save({ mic: false })}>
                  Record without my voice
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            <button className="btn primary block lg" onClick={start} disabled={!canRecord}>
              {busy ? <Spinner size={14} /> : <span className="dot" aria-hidden="true" />}
              {busy ? "Starting…" : inCall || platform !== "other" ? "Record meeting" : "Record this tab"}
            </button>
            {cloudSpeech && (
              <p className="small muted" data-testid="cloud-speech-note">
                Transcribed live by Cloud AI. Nothing downloads.
              </p>
            )}
            {!settings.mic && (
              <p className="small muted" data-testid="mic-off-note">
                Mic is off: only the other people are transcribed, not you.
              </p>
            )}
          </>
        )}
      </section>

      <div className="hstack">
        <button
          className="chip"
          aria-pressed={settings.mic}
          onClick={() => void save({ mic: !settings.mic })}
          title={settings.mic ? "Your voice is transcribed as “You”" : "Your voice is not transcribed, only the other people"}
        >
          {settings.mic ? <MicIcon size={14} /> : <MicOffIcon size={14} />}
          <span>{settings.mic ? "Mic on" : "Mic off"}</span>
        </button>
        {cloudSpeech ? (
          <span className="chip grow" style={{ flex: "0 1 auto", cursor: "default" }} data-testid="cloud-speech-chip" title="Transcribed live by Cloud AI. Change it in Settings.">
            <CloudIcon size={14} />
            <span>Cloud AI · live</span>
          </span>
        ) : (
          <button className="chip grow" style={{ flex: "0 1 auto" }} onClick={() => setSheet(true)} aria-label="Speech model">
            <ChipIcon size={14} />
            <span>
              {settings.tier === "auto" ? "Auto · " : ""}
              {tier ? TIERS[tier].name : "Checking this laptop…"}
            </span>
          </button>
        )}
      </div>

      {shown && (
        <div className="banner bad" role="alert">
          <AlertIcon size={14} />
          <span className="grow">{shown}</span>
          {status.error && !error && (
            <button className="btn link" onClick={() => void ask({ type: "dismiss" })}>
              Dismiss
            </button>
          )}
        </div>
      )}

      <UnsavedCalls />

      <div className="stack" style={{ marginTop: "auto", gap: 12 }}>
        <div className="hstack" style={{ gap: 8 }}>
          <button className="row card grow" style={{ padding: "8px 12px" }} onClick={onWorkspaces} aria-label="Change workspace">
            <span className="grow">
              <span className="label">Saving to</span>
              <span className="name">{auth.workspace?.name}</span>
            </span>
            <ChevronRightIcon size={16} className="chev" />
          </button>
          {auth.page && (
            <button
              className="btn open-web"
              title="Open this workspace in the Sylence web app (you sign in there separately)"
              onClick={() => void ask({ type: "openWebApp", appId: auth.workspace?.appId }).catch(() => undefined)}
            >
              <ExternalIcon size={14} /> Web app
            </button>
          )}
        </div>
        <p className="foot">
          <LockIcon size={13} />
          <span>Transcript and recording sealed in your workspace</span>
        </p>
      </div>
    </main>
  );
}
