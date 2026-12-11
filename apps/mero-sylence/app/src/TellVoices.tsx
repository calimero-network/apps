import { useEffect, useRef, useState } from "react";
import { VOICE_MODELS, type FromSpeech, type ToSpeech } from "./ai/speechProtocol";
import { detectDevice, uploadPlan, type DeviceInfo } from "./lib/device";
import { decodeTo16kMono } from "./lib/upload";
import { inRuns, unnamedLines, voiceNames, worthTellingVoices, type VoiceLine } from "./lib/voices";
import type { MeetingView } from "./sylenceApi";
import type { Workspace } from "./useWorkspace";
import { recordingBlob } from "./useRecording";
import { Icon } from "./ui";
import { useModelConsent, type MissingModels } from "./useModelConsent";
import { setVoicesJob, useVoicesJob, voicesStep } from "./lib/voicesJobs";

export type VoicesWorkerFactory = () => Pick<Worker, "postMessage" | "terminate" | "onmessage" | "onerror">;
const defaultWorker: VoicesWorkerFactory = () => new Worker(new URL("./ai/speech.worker.ts", import.meta.url), { type: "module" });

type Run =
  | { phase: "idle" }
  | { phase: "running"; step: string; fraction: number }
  | { phase: "done"; named: number }
  | { phase: "error"; error: string };

/**
 * "Tell voices apart": for a call whose page showed no names, the saved
 * recording is played through the voice models on this laptop (no transcript
 * is redone), and each unnamed line is named after its voice, "Voice 1",
 * "Voice 2", for everyone in the workspace. Rename a voice afterwards in Talk
 * time. The recorder or the workspace's owner. A job an upload left running in
 * the background ({@link useVoicesJob}) shows here too, and its failure offers this.
 */
export function TellVoices({
  workspace,
  meeting,
  lines,
  createWorker = defaultWorker,
  decode = decodeTo16kMono,
  getRecording = recordingBlob,
  detect = detectDevice,
  modelsMissing,
}: {
  workspace: Pick<Workspace, "act" | "blobs">;
  meeting: Pick<MeetingView, "id" | "audio">;
  lines: readonly VoiceLine[];
  createWorker?: VoicesWorkerFactory;
  decode?: typeof decodeTo16kMono;
  getRecording?: typeof recordingBlob;
  detect?: () => Promise<DeviceInfo>;
  /** Which models still need downloading (lib/storedModels.ts); a test passes its own. */
  modelsMissing?: MissingModels;
}) {
  const consent = useModelConsent(modelsMissing);
  const [run, setRun] = useState<Run>({ phase: "idle" });
  const job = useVoicesJob(meeting.id);
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const worker = useRef<ReturnType<VoicesWorkerFactory> | null>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    let live = true;
    void detect()
      .then((d) => live && setDevice(d))
      .catch(() => undefined);
    return () => {
      live = false;
      worker.current?.terminate();
    };
  }, [detect]);
  const plan = device ? uploadPlan(device) : null;
  const unnamed = unnamedLines(lines).length;
  const worth = worthTellingVoices(lines);

  const cancel = () => {
    cancelled.current = true;
    worker.current?.terminate();
    worker.current = null;
    setRun({ phase: "idle" });
  };

  const start = async () => {
    if (!meeting.audio) return;
    // The voice models download only once approved; Cancel leaves the offer as it was.
    if (!(await consent.confirm([VOICE_MODELS.segmentation.repo, VOICE_MODELS.embedding.repo]))) return;
    cancelled.current = false;
    setVoicesJob(meeting.id, null);
    setRun({ phase: "running", step: "Reading the recording", fraction: 0 });
    try {
      const blob = await getRecording(workspace.blobs, meeting.id, meeting.audio);
      const { audio } = await decode(blob);
      if (cancelled.current) return;
      setRun({ phase: "running", step: "Loading the voice models", fraction: 0.1 });
      const turns = await new Promise<Extract<FromSpeech, { type: "done" }>["turns"]>((resolve, reject) => {
        const w = createWorker();
        worker.current = w;
        w.onmessage = (e: MessageEvent<FromSpeech>) => {
          const m = e.data;
          if (m.type === "progress") setRun({ phase: "running", ...voicesStep(m) });
          else if (m.type === "done") resolve(m.turns);
          else if (m.type === "error") reject(new Error(m.error));
        };
        w.onerror = (e) => reject(new Error(e.message || "the voice models stopped"));
        const msg: ToSpeech = { type: "voices", audio };
        w.postMessage(msg, [audio.buffer]);
      });
      worker.current?.terminate();
      worker.current = null;
      if (cancelled.current) return;
      const names = voiceNames(lines, turns);
      if (!names.length) {
        setRun({ phase: "error", error: "No separate voices were found in the recording." });
        return;
      }
      setRun({ phase: "running", step: "Saving the names", fraction: 0.9 });
      let named = 0;
      for (const batch of inRuns(names)) {
        if (cancelled.current) return;
        named += Number(await workspace.act((c) => c.nameSegments({ meetingId: meeting.id, names: batch })));
      }
      setRun({ phase: "done", named });
    } catch (e) {
      if (cancelled.current) return;
      worker.current?.terminate();
      worker.current = null;
      setRun({ phase: "error", error: e instanceof Error ? e.message : String(e) });
    }
  };

  if (run.phase === "done") {
    return (
      <p className="voices-note" role="status" data-testid="voices-done">
        <Icon name="check" size={14} /> Named {run.named} {run.named === 1 ? "line" : "lines"} by voice. Rename a voice in Talk time.
      </p>
    );
  }
  // A run already under way finishes even if the lines change under it; so does one an upload started.
  const running = run.phase === "running" ? { ...run, cancel } : job && "step" in job ? job : null;
  if (running) {
    return (
      <div className="voices-run" aria-live="polite" data-testid="voices-running">
        <span className="voices-step">
          <span className="btn-spinner" aria-hidden="true" /> {running.step}…
        </span>
        <span className="voices-bar" role="progressbar" aria-valuenow={Math.round(running.fraction * 100)} aria-label={running.step}>
          <span style={{ width: `${Math.max(3, running.fraction * 100)}%` }} />
        </span>
        {running.cancel && (
          <button type="button" className="btn small ghost" onClick={running.cancel}>
            Cancel
          </button>
        )}
      </div>
    );
  }
  const failed = run.phase === "error" ? run.error : job && "error" in job ? `Telling the voices apart failed: ${job.error}` : null;
  if (!worth || !meeting.audio) return null;
  const blocked = plan && !plan.ok ? plan.reason : null;
  return (
    <div className="voices-offer" data-testid="tell-voices">
      <span className="grow">
        <span className="strong">
          {unnamed} {unnamed === 1 ? "line has" : "lines have"} no speaker name
        </span>
        <span className="dim small">
          {blocked ?? "Tell the voices apart from the recording, on this laptop. Lines are named Voice 1, Voice 2, … for everyone."}
        </span>
        {failed && (
          <span className="err small" role="alert">
            {failed}
          </span>
        )}
      </span>
      <button type="button" className="btn small" onClick={() => void start()} disabled={!!blocked || !plan}>
        <Icon name="users" size={14} /> {failed ? "Try again" : "Tell voices apart"}
      </button>
      {consent.dialog}
    </div>
  );
}
