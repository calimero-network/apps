import { useCallback, useEffect, useRef, useState } from "react";
import { chosenTier, describeDevice, describeTime, detectDevice, uploadPlan, type DeviceInfo, type TierOption } from "./lib/device";
import { Upload } from "@calimero-network/mero-icons";
import { LANGUAGES, TIERS, type TierId } from "../../extension/src/lib/tiers";
import { findActions } from "../../extension/src/lib/actionItems";
import { VOICE_MODELS, type FromSpeech, type SpeechStage, type ToSpeech } from "./ai/speechProtocol";
import {
  ACCEPT,
  assignSpeakers,
  audioMime,
  batches,
  decodeTo16kMono,
  probeDuration,
  formatBytes,
  MAX_AUDIO_BYTES,
  isAudioFile,
  labelSpeakers,
  MAX_DURATION_MS,
  MAX_UNPROBED_BYTES,
  unkeptType,
  titleFromFile,
  toSegmentInputs,
  tooLargeForAudio,
  type Turn,
} from "./lib/upload";
import { plainError } from "./lib/errors";
import { formatMb } from "./lib/modelDownloads";
import { RUNTIME_BYTES } from "./ai/download";
import { formatWhen } from "./lib/transcript";
import { CLOUD_AI_READY, getAnalyzeWith, setAnalyzeWith, type AnalyzeWith } from "./lib/analyzeWith";
import { billing as defaultBilling, CALLS_PER_PACK, canAffordRun, gateCloudAiRun, OUT_OF_CREDITS, type BillingClient } from "./lib/billing";
import { ahead, encodePieces, pieceBounds, pieceEncoder, toBase64Url, type PieceEncoder } from "./lib/cloudPieces";
import { describeFailures, PieceTracker, sendPieces } from "./lib/cloudTranscribe";
import { inRuns, voiceNames } from "./lib/voices";
import type { AttachAudioArgs } from "./generated/client";
import type { MeetingView, SegmentView } from "./sylenceApi";
import { missingModels } from "./lib/storedModels";
import { ModelPicker } from "./ModelPicker";
import { Icon } from "./ui";
import { useModelConsent, type MissingModels } from "./useModelConsent";
import { rememberRecording } from "./useRecording";
import { audioParts, type Workspace } from "./useWorkspace";
import { useLeaveWarning } from "./useLeaveWarning";
import { setVoicesJob, voicesStep } from "./lib/voicesJobs";
import "./upload.css";

type StepId = "decode" | "load" | "transcribe" | "voices" | "diarize" | "save" | "actions";

/** `preparing`: said once a model's bytes are all in, while the runtime sets it up. */
const STEPS: { id: StepId; label: string; preparing?: string }[] = [
  { id: "decode", label: "Reading the recording" },
  { id: "load", label: "Loading the speech model", preparing: "Preparing the speech model" },
  { id: "transcribe", label: "Transcribing" },
  { id: "voices", label: "Loading the voice models", preparing: "Preparing the voice models" },
  { id: "diarize", label: "Telling voices apart" },
  { id: "save", label: "Saving to the workspace" },
  { id: "actions", label: "Finding action items" },
];

/** With Cloud AI: no speech model to load; the voices are told apart after the dialog closes. */
const CLOUD_STEPS: { id: StepId; label: string; preparing?: string }[] = [
  { id: "decode", label: "Reading the recording" },
  { id: "transcribe", label: "Transcribing with Cloud AI" },
  { id: "save", label: "Saving to the workspace" },
  { id: "actions", label: "Finding action items" },
];

/** How much of the whole bar each step is. */
const WEIGHT: Record<StepId, number> = { decode: 0.04, load: 0.12, transcribe: 0.52, voices: 0.04, diarize: 0.16, save: 0.1, actions: 0.02 };
const CLOUD_WEIGHT: Record<StepId, number> = { decode: 0.04, load: 0, transcribe: 0.8, voices: 0, diarize: 0, save: 0.12, actions: 0.04 };

/** Said on the meeting a Cloud AI upload opens, while its voices are still being told apart. */
export const SPEAKERS_LATER = "The speakers are being told apart on this laptop; their names appear here once that is done, if this tab stays open.";

/** The speech model a meeting Cloud AI transcribed names. */
export const CLOUD_SPEECH_MODEL = "Cloud AI";

/** What the dialog says about Cloud AI, and what it downloads. */
/** The voice models and the ONNX runtime they run on, MB: what a first upload downloads to tell voices apart. */
const VOICES_MB = Math.round(VOICE_MODELS.segmentation.sizeMb + VOICE_MODELS.embedding.sizeMb + RUNTIME_BYTES / 1_000_000);

export const CLOUD_SUMMARY = `Transcribed by Cloud AI. Only the voice models (${formatMb(VOICES_MB)}) download, once, to tell voices apart.`;

interface Run {
  step: StepId;
  fraction: number;
  /** A download's bytes so far and in all. */
  bytes?: { loaded: number; total: number };
  /** Cloud AI: pieces transcribed so far, and in all. */
  count?: { done: number; total: number };
}

/** `12.3 / 30.1 MB`. */
function formatDownload({ loaded, total }: { loaded: number; total: number }): string {
  const mb = (n: number) => (n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0);
  return `${mb(loaded)} / ${mb(total)} MB`;
}

class Cancelled extends Error {}

/** A meeting a run started: `note` says what is saved so far, `kept` that its audio is. */
interface StartedMeeting {
  id: string;
  note: string;
  durationMs: number;
  kept?: boolean;
  /** Its recording was refused because meeting `other` holds the same file; `move` moves it here. */
  elsewhere?: { other: string; move: AttachAudioArgs };
}

/** The recording another meeting holds: that meeting, when it can be read, and whether the caller may move it. */
interface Elsewhere {
  meetingId: string;
  other: string;
  holder: MeetingView | null;
  mine: boolean;
  move: AttachAudioArgs;
}

/** The meeting holding the same file, from `attachAudio`'s `InAnotherMeeting` refusal. */
function heldBy(e: unknown): string | null {
  const { appCode, fields } = (e ?? {}) as { appCode?: unknown; fields?: { meetingId?: unknown } };
  return appCode === "InAnotherMeeting" && typeof fields?.meetingId === "string" ? fields.meetingId : null;
}

/** The speech model last picked for an upload, kept for the next one. */
const TIER_KEY = "sylence.upload.tier";

function rememberedTier(): TierId | null {
  try {
    const v = localStorage.getItem(TIER_KEY);
    return v && v in TIERS ? (v as TierId) : null;
  } catch {
    return null;
  }
}

function rememberTier(tier: TierId) {
  try {
    localStorage.setItem(TIER_KEY, tier);
  } catch {
    // Storage refused (private mode, quota): the choice lasts this dialog.
  }
}

const VOICE_REPOS = [VOICE_MODELS.segmentation.repo, VOICE_MODELS.embedding.repo];

/** "Downloads Whisper base (77 MB) and the voice models (36 MB) once, then transcribes here, about …". */
function summary(o: TierOption, voicesMissing: boolean): string {
  const downloads = [
    ...(o.cached ? [] : [`${o.name} (${formatMb(o.sizeMb)})`]),
    ...(voicesMissing ? [`the voice models (${formatMb(VOICES_MB)})`] : []),
  ];
  const time = describeTime(o.minutesPerHour);
  return downloads.length
    ? `Downloads ${downloads.join(" and ")} once, then transcribes on this device: ${time}.`
    : `Everything is on this device already: ${time}.`;
}

function overall(run: Run, engine: AnalyzeWith): number {
  const [steps, weight] = engine === "cloud" ? [CLOUD_STEPS, CLOUD_WEIGHT] : [STEPS, WEIGHT];
  let done = 0;
  for (const s of steps) {
    if (s.id === run.step) return done + weight[s.id] * run.fraction;
    done += weight[s.id];
  }
  return done;
}

type Read = <T>(fn: (c: NonNullable<Workspace["client"]>) => Promise<T>) => Promise<T>;

/** What the voice models answered: who spoke when, or why not (`null`: cancelled). */
type VoicesResult = { turns: Turn[] } | { error: string | null };

/** Names a saved meeting's lines by voice once `voices` lands (one voice found: one speaker), saying how it goes in its job. */
async function nameVoices(voices: Promise<VoicesResult>, read: Read, act: Workspace["act"], meetingId: string): Promise<void> {
  const result = await voices;
  if (!("turns" in result)) return;
  setVoicesJob(meetingId, { meetingId, step: "Saving the names", fraction: 0.95 });
  try {
    const lines = await allLines(read, meetingId);
    const named = result.turns.length
      ? voiceNames(lines, result.turns, "Speaker")
      : lines.filter((l) => l.speaker === "others" && !l.name.trim()).map((l) => ({ seq: l.seq, name: "Speaker 1" }));
    for (const names of inRuns(named)) await act((c) => c.nameSegments({ meetingId, names }));
    setVoicesJob(meetingId, null);
  } catch (e) {
    setVoicesJob(meetingId, { meetingId, error: `The speaker names could not be saved: ${plainError(e)}` });
  }
}

/** Every line of a meeting, a page at a time. */
async function allLines(read: Read, meetingId: string): Promise<SegmentView[]> {
  const out: SegmentView[] = [];
  let from: number | null = 0;
  for (let round = 0; from !== null && round < 100; round++) {
    const fromSeq: number = from;
    const page = await read((c) => c.transcript({ meetingId, fromSeq, limit: 500 }));
    out.push(...page.segments);
    from = page.next ?? null;
  }
  return out;
}


/**
 * Upload a recording: it is decoded and transcribed on this laptop or by Cloud
 * AI (in pieces, through the contract's `transcribePiece`), its voices told
 * apart on this laptop, and it becomes a meeting (platform `upload`) with the
 * audio kept for playback when it fits in one blob.
 */
/** The speech worker as the dialog starts it; a test passes its own. */
export type SpeechWorkerFactory = () => Pick<Worker, "postMessage" | "terminate" | "onmessage" | "onerror">;
const defaultSpeechWorker: SpeechWorkerFactory = () => new Worker(new URL("./ai/speech.worker.ts", import.meta.url), { type: "module" });

export function UploadRecording({
  workspace,
  onDone,
  onClose,
  createWorker = defaultSpeechWorker,
  decode = decodeTo16kMono,
  probe = probeDuration,
  detect = detectDevice,
  modelsMissing,
  makeEncoder = pieceEncoder,
  billing = defaultBilling(),
  pollMs,
}: {
  /**
   * `subscribe` lets a Cloud AI run hear of each piece sooner than its poll; `client`
   * reads how the pieces went without making the page re-read everything (`act` does).
   */
  workspace: Pick<Workspace, "act" | "blobs"> & Partial<Pick<Workspace, "subscribe" | "client">>;
  /** The meeting is saved; `note` says what did not go as asked (the audio not kept). */
  onDone: (meetingId: string, note?: string) => void;
  onClose: () => void;
  createWorker?: SpeechWorkerFactory;
  decode?: typeof decodeTo16kMono;
  probe?: typeof probeDuration;
  /** What this device can run (lib/device.ts). */
  detect?: () => Promise<DeviceInfo>;
  /** Which models still need downloading (lib/storedModels.ts); a test passes its own. */
  modelsMissing?: MissingModels;
  /** How Cloud AI pieces are encoded (lib/cloudPieces.ts); a test passes its own. */
  makeEncoder?: () => Promise<PieceEncoder>;
  /** Cloud AI calls (`VITE_SYLENCE_BILLING`); `null` when billing is off. */
  billing?: BillingClient | null;
  /** How often a Cloud AI run reads how its pieces went. */
  pollMs?: number;
}) {
  const consent = useModelConsent(modelsMissing);
  const ref = useRef<HTMLDialogElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [language, setLanguage] = useState("en");
  const [keepAudio, setKeepAudio] = useState(true);
  /** Who transcribes: this laptop, or Cloud AI when the workspace analyzes with it. */
  const [engine, setEngine] = useState<AnalyzeWith>(() => (getAnalyzeWith() === "cloud" ? "cloud" : "local"));
  // While Cloud AI is coming soon, everything runs on this laptop.
  const cloud = CLOUD_AI_READY && engine === "cloud";
  /** This device, read once the dialog opens; `null` while it is read. */
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  /** The model the person picked here or last time; `null` follows the recommendation. */
  const [choice, setChoice] = useState<TierId | null>(rememberedTier);
  const plan = device ? uploadPlan(device, language) : null;
  const tier = plan?.ok ? chosenTier(plan, choice) : null;
  const option = plan?.ok ? plan.options.find((o) => o.id === tier) : undefined;
  const choose = (t: TierId) => {
    setChoice(t);
    rememberTier(t);
  };
  /** The voice models are still to download (for the summary); `null` until known. */
  const [voicesMissing, setVoicesMissing] = useState<boolean | null>(null);
  const missing = modelsMissing ?? missingModels;
  useEffect(() => {
    let live = true;
    void missing(VOICE_REPOS)
      .then((m) => live && setVoicesMissing(m.length > 0))
      .catch(() => live && setVoicesMissing(true));
    return () => {
      live = false;
    };
    // Once per dialog: a test's inline function changes identity every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** The device check, started when the dialog opens; a run started before it ends waits for it. */
  const deviceCheck = useRef<Promise<DeviceInfo> | null>(null);
  useEffect(() => {
    let live = true;
    // Unknown: the small model, which any desktop runs.
    const unknown: DeviceInfo = { webgpu: false, maxBufferSize: 0, memoryGb: 0, cores: 0, chromeOS: false, mobile: false, gpu: null, cached: [] };
    const check = detect().catch(() => unknown);
    deviceCheck.current = check;
    void check.then((d) => live && setDevice(d));
    return () => {
      live = false;
    };
  }, [detect]);
  const [dragging, setDragging] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What is already in the workspace when something fails after the meeting started. */
  const [saved, setSaved] = useState<{ meetingId: string; note: string } | null>(null);
  /** A transcript whose save failed, kept so it can be sent again. */
  const [unsaved, setUnsaved] = useState<{ meetingId: string; segments: ReturnType<typeof toSegmentInputs> } | null>(null);
  const [elsewhere, setElsewhere] = useState<Elsewhere | null>(null);
  const [moving, setMoving] = useState(false);
  const worker = useRef<ReturnType<SpeechWorkerFactory> | null>(null);
  /** Rejects the model run in flight, so a cancel ends `start`. */
  const stopRun = useRef<(() => void) | null>(null);
  /** The run that counts; a cancelled or replaced run sees a different number and stops. */
  const runId = useRef(0);
  /** The meeting the current run started, once it has. */
  const started = useRef<StartedMeeting | null>(null);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) {
      if (typeof el.showModal === "function") el.showModal();
      else el.setAttribute("open", "");
    }
    return () => {
      runId.current += 1;
      worker.current?.terminate();
      // A terminated worker answers nothing: settle the run waiting on it.
      stopRun.current?.();
      stopRun.current = null;
      // Closed mid-run (a workspace switch, signing out): a meeting already started is ended, not left live.
      const meeting = started.current;
      started.current = null;
      if (meeting) {
        void workspaceRef.current
          .act((c) => c.endMeeting({ meetingId: meeting.id, durationMs: meeting.durationMs }))
          .catch(() => undefined);
      }
    };
  }, []);

  const audioRefusal = file ? (unkeptType(file) ?? tooLargeForAudio(file.size)) : null;
  const busy = run !== null;
  useLeaveWarning(busy);

  const pick = (f: File | undefined | null) => {
    if (!f) return;
    setError(null);
    setSaved(null);
    setUnsaved(null);
    if (!isAudioFile(f)) {
      setError("That file is not a recording Sylence can read. Use mp3, m4a, wav, webm, ogg or mp4.");
      return;
    }
    setFile(f);
  };

  const close = useCallback(() => {
    if (busy) return;
    onClose();
  }, [busy, onClose]);

  /** A meeting that will not be finished is ended, so it does not stay live; best effort. */
  const settle = (meeting: StartedMeeting, why: string) => {
    void workspace.act((c) => c.endMeeting({ meetingId: meeting.id, durationMs: meeting.durationMs })).catch(() => undefined);
    setSaved({
      meetingId: meeting.id,
      note: meeting.note ? `${meeting.note}; ${why}` : `The meeting was started, but its transcript was not fully saved; ${why}`,
    });
  };

  const cancel = () => {
    runId.current += 1;
    worker.current?.terminate();
    worker.current = null;
    stopRun.current?.();
    stopRun.current = null;
    setRun(null);
    const meeting = started.current;
    started.current = null;
    if (meeting) {
      settle(meeting, "the rest was cancelled.");
      setError(null);
    } else {
      setError("Cancelled. Nothing was saved.");
    }
  };

  const moveHere = async (to: Elsewhere) => {
    setMoving(true);
    setError(null);
    try {
      const m = await workspace.act((c) => c.moveAudio(to.move));
      if (m.audio && file) void rememberRecording(workspace.blobs.appId, m.audio.blob, file.slice(0, file.size, to.move.mime));
      setElsewhere(null);
      setSaved({ meetingId: to.meetingId, note: "The transcript and the audio are saved; the recording moved to this meeting." });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMoving(false);
    }
  };

  /**
   * Transcribe, once the models this run downloads (the speech model for this
   * device, and the voice models) are approved. Cancel leaves the dialog as it was.
   */
  const transcribe = async () => {
    if (!file || saved) return;
    // The engine picked here is the one later summaries and notes start from.
    if (CLOUD_AI_READY) setAnalyzeWith(engine);
    if (cloud) {
      // Cloud AI transcribes: only the voice models download.
      if (!(await consent.confirm(VOICE_REPOS))) return;
      await startCloud();
      return;
    }
    const checked = device ?? (await deviceCheck.current);
    const runPlan = checked ? uploadPlan(checked, language) : null;
    // A device that cannot run it downloads nothing: `start` says why.
    if (runPlan?.ok) {
      const speech = TIERS[chosenTier(runPlan, choice)].repo;
      if (!(await consent.confirm([speech, ...VOICE_REPOS]))) return;
    }
    await start();
  };

  const start = async () => {
    if (!file || saved) return;
    const me = ++runId.current;
    started.current = null;
    setError(null);
    const live = () => me === runId.current;
    const step = (id: StepId, fraction = 0) => {
      if (!live()) throw new Cancelled();
      setRun({ step: id, fraction });
    };
    try {
      step("decode");
      // The length first, from the file's header: a long file is refused before it is decoded.
      const probed = await probe(file);
      if (probed !== null && probed > MAX_DURATION_MS) throw new Error("Recordings up to 3 hours can be uploaded.");
      if (probed === null && file.size > MAX_UNPROBED_BYTES) {
        throw new Error("This browser cannot tell how long this recording is, and it is too large to read without knowing. Try an mp3 or m4a copy.");
      }
      step("decode", 0.2);
      const { audio, durationMs } = await decode(file);
      if (durationMs > MAX_DURATION_MS) throw new Error("Recordings up to 3 hours can be uploaded.");
      if (durationMs < 1_000) throw new Error("This recording is shorter than a second.");
      step("load");
      const checked = device ?? (await deviceCheck.current);
      const runPlan = checked ? uploadPlan(checked, language) : null;
      if (!runPlan || !runPlan.ok) throw new Error(runPlan && !runPlan.ok ? runPlan.reason : "This device could not be checked.");
      const tier = chosenTier(runPlan, choice);

      const { chunks, turns, modelId } = await new Promise<{
        chunks: Extract<FromSpeech, { type: "done" }>["chunks"];
        turns: Extract<FromSpeech, { type: "done" }>["turns"];
        modelId: string;
      }>((resolve, reject) => {
        if (!live()) {
          reject(new Cancelled());
          return;
        }
        stopRun.current = () => reject(new Cancelled());
        const w = createWorker();
        worker.current = w;
        let modelId = "whisper";
        const stageStep: Record<SpeechStage, StepId> = { load: "load", transcribe: "transcribe", voices: "voices", diarize: "diarize" };
        w.onmessage = (e: MessageEvent<FromSpeech>) => {
          if (!live()) return;
          const m = e.data;
          if (m.type === "progress") setRun({ step: stageStep[m.stage], fraction: m.fraction, ...(m.bytes ? { bytes: m.bytes } : {}) });
          else if (m.type === "model") modelId = m.modelId;
          else if (m.type === "done") resolve({ chunks: m.chunks, turns: m.turns, modelId });
          else reject(new Error(m.error));
        };
        w.onerror = (e) => reject(new Error(e.message || "the speech model stopped"));
        const msg: ToSpeech = { type: "run", audio, language, tier };
        // The rendered buffer is the page's own: it moves to the worker, no copy.
        w.postMessage(msg, [audio.buffer]);
      });
      worker.current?.terminate();
      worker.current = null;
      stopRun.current = null;
      if (!live()) throw new Cancelled();

      const lines = labelSpeakers(assignSpeakers(chunks, turns));
      const segments = toSegmentInputs(lines);
      if (segments.length === 0) throw new Error("No speech was found in this recording.");

      step("save");
      const id = await workspace.act((c) =>
        c.startMeeting({ title: titleFromFile(file.name), platform: "upload", url: "", model: modelId, language }),
      );
      const meeting: StartedMeeting = { id, note: "", durationMs };
      if (!live()) {
        // Cancelled while the meeting was being started: it exists now, so end it.
        setError(null);
        settle(meeting, "the rest was cancelled.");
        return;
      }
      started.current = meeting;
      const parts = batches(segments, 100);
      try {
        for (let i = 0; i < parts.length; i++) {
          step("save", (0.7 * i) / parts.length);
          await workspace.act((c) => c.appendSegments({ meetingId: id, segments: parts[i]! }));
        }
      } catch (e) {
        if (!(e instanceof Cancelled)) setUnsaved({ meetingId: id, segments });
        throw e;
      }
      meeting.note = "The transcript is saved";
      await finish(meeting, segments, live, step);
    } catch (e) {
      await fail(e, live);
    }
  };

  /** Sends a transcript whose save failed again: the contract skips the lines it already has. */
  const resave = async () => {
    if (!unsaved) return;
    const me = ++runId.current;
    setError(null);
    const parts = batches(unsaved.segments, 100);
    try {
      for (let i = 0; i < parts.length; i++) {
        if (me !== runId.current) return;
        setRun({ step: "save", fraction: i / parts.length });
        await workspace.act((c) => c.appendSegments({ meetingId: unsaved.meetingId, segments: parts[i]! }));
      }
      if (me !== runId.current) return;
      setUnsaved(null);
      setRun(null);
      onDone(unsaved.meetingId);
    } catch (e) {
      if (me !== runId.current) return;
      setRun(null);
      setError(plainError(e));
    }
  };

  /**
   * A run that stopped on an error: a started meeting keeps its audio (the
   * transcript is what failed, not the recording), is ended, and the error shown.
   */
  const fail = async (e: unknown, live: () => boolean) => {
    if (!live() || e instanceof Cancelled) return;
    worker.current?.terminate();
    worker.current = null;
    // Settles a voices job already shown, which a terminated worker would leave loading.
    stopRun.current?.();
    stopRun.current = null;
    const meeting = started.current;
    let audioNote: string | null = null;
    if (meeting && !meeting.kept) {
      try {
        audioNote = await keepRecording(meeting, live, (fraction) => setRun({ step: "save", fraction }));
      } catch {
        // Cancelled while the audio went up: `cancel` ended the meeting.
      }
      if (!live()) return;
    }
    setRun(null);
    started.current = null;
    if (meeting) settle(meeting, audioNote ? `the rest did not finish. ${audioNote}` : "the rest did not finish.");
    setError(plainError(e));
  };

  /**
   * The recording kept in the workspace for playback, when asked and it fits,
   * whether or not its transcript was saved. Returns why it was not kept, when
   * keeping it was asked for and failed; a cancel during it throws.
   */
  const keepRecording = async (
    meeting: StartedMeeting,
    live: () => boolean,
    progress: (fraction: number) => void,
  ): Promise<string | null> => {
    const mime = file ? audioMime(file) : null;
    if (!file || !keepAudio || audioRefusal || !mime) return null;
    progress(0.75);
    let move: AttachAudioArgs | null = null;
    try {
      // At the account's cap the upload would be refused after sending it all: ask first.
      const left = await workspace.act((c) => c.recordingsLeft());
      if (left === 0) throw new Error("you keep 100 recordings already; remove one to keep this one");
      const bytes = new Uint8Array(await file.arrayBuffer());
      move = { meetingId: meeting.id, parts: audioParts(bytes).length, mime, durationMs: meeting.durationMs };
      progress(0.8);
      const audio = await workspace.blobs.upload(meeting.id, bytes, mime, meeting.durationMs);
      meeting.kept = true;
      progress(0.9);
      // The uploader has the bytes already: keep them, so playback does not download them again.
      void rememberRecording(workspace.blobs.appId, audio.blob, file.slice(0, file.size, mime));
      meeting.note = meeting.note
        ? "The transcript and the audio are saved"
        : "The audio is saved, but the transcript is missing or incomplete";
      return null;
    } catch (e) {
      if (e instanceof Cancelled || !live()) throw e;
      const other = heldBy(e);
      if (other && move) meeting.elsewhere = { other, move };
      // The transcript is the point; a recording that could not be kept is noted, and the run goes on.
      return `The audio could not be kept: ${plainError(e)}`;
    }
  };

  /**
   * With the transcript saved: the audio kept (when asked and it fits), the
   * meeting ended, its action items found, and the dialog done. `note` says
   * what did not go as asked.
   */
  const finish = async (
    meeting: StartedMeeting,
    lines: readonly { seq: number; speaker: string; name?: string; text: string }[],
    live: () => boolean,
    step: (id: StepId, fraction?: number) => void,
    note: string | null = null,
  ) => {
    if (!file) return;
    const { id, durationMs } = meeting;
    /** Why the audio was not kept, when keeping it was asked for and failed. */
    const audioNote = await keepRecording(meeting, live, (fraction) => step("save", fraction));
    step("save", 0.95);
    await workspace.act((c) => c.endMeeting({ meetingId: id, durationMs }));

    step("actions");
    const found = findActions(lines.map((s) => ({ seq: s.seq, speaker: s.speaker, name: s.name ?? "", text: s.text })));
    for (let i = 0; i < found.length; i++) {
      step("actions", i / found.length);
      const a = found[i]!;
      await workspace.act((c) => c.addAction({ meetingId: id, text: a.text, assignee: a.assignee, sourceSeq: a.sourceSeq }));
    }
    if (!live()) return;
    if (meeting.elsewhere) {
      const { other, move } = meeting.elsewhere;
      const [holder, me] = await Promise.all([
        workspace.act((c) => c.getMeeting({ meetingId: other })).catch(() => null),
        workspace.act((c) => c.myAccount()).catch(() => null),
      ]);
      if (!live()) return;
      started.current = null;
      setRun(null);
      setElsewhere({ meetingId: id, other, holder, mine: !!holder && holder.recorder === me, move });
      return;
    }
    started.current = null;
    setRun(null);
    const notes = [note, audioNote].filter(Boolean).join(" ");
    if (notes) onDone(id, notes);
    else onDone(id);
  };

  /**
   * Cloud AI: the recording is decoded here, cut at pauses into pieces of at
   * most 240 KiB, and each sent through the contract (`transcribePiece`), a few
   * at a time; the contract stores each piece's lines when its transcript
   * lands. Meanwhile the voice models, downloading from the start, tell the
   * voices apart on this laptop, and their labels name the lines after.
   */
  const startCloud = async () => {
    if (!file || saved) return;
    const me = ++runId.current;
    started.current = null;
    setError(null);
    const live = () => me === runId.current;
    const step = (id: StepId, fraction = 0) => {
      if (!live()) throw new Cancelled();
      setRun({ step: id, fraction });
    };
    let tracker: PieceTracker | null = null;
    let unsubscribe: (() => void) | undefined;
    /** Rejects the voice run in flight. */
    let stopVoices: (() => void) | null = null;
    stopRun.current = () => {
      tracker?.stop();
      stopVoices?.();
    };
    try {
      step("decode");
      const w = createWorker();
      worker.current = w;
      w.postMessage({ type: "prepare" } satisfies ToSpeech);
      const probed = await probe(file);
      if (probed !== null && probed > MAX_DURATION_MS) throw new Error("Recordings up to 3 hours can be uploaded.");
      if (probed === null && file.size > MAX_UNPROBED_BYTES) {
        throw new Error("This browser cannot tell how long this recording is, and it is too large to read without knowing. Try an mp3 or m4a copy.");
      }
      step("decode", 0.2);
      const { audio, durationMs } = await decode(file);
      if (durationMs > MAX_DURATION_MS) throw new Error("Recordings up to 3 hours can be uploaded.");
      if (durationMs < 1_000) throw new Error("This recording is shorter than a second.");
      // One call per recording, whatever its length; a later Cloud AI run on it is covered.
      const shape = { minutes: durationMs / 60_000, people: 0 };
      if (billing && !(await canAffordRun(billing, shape))) {
        throw new Error(`${OUT_OF_CREDITS}: you have none left. Buy ${CALLS_PER_PACK} more, or transcribe on this laptop for free.`);
      }
      step("decode", 0.6);
      const encoder = await makeEncoder();
      const bounds = pieceBounds(audio, encoder);
      step("transcribe");
      const id = await workspace.act((c) =>
        c.startMeeting({ title: titleFromFile(file.name), platform: "upload", url: "", model: CLOUD_SPEECH_MODEL, language }),
      );
      const meeting: StartedMeeting = { id, note: "", durationMs };
      if (!live()) {
        setError(null);
        settle(meeting, "the rest was cancelled.");
        return;
      }
      started.current = meeting;
      if (billing) {
        const check = await gateCloudAiRun(billing, shape, id);
        if (!check.ok) throw new Error(check.message);
      }
      // Reads go straight to the client: through `act` each poll would re-read the whole page.
      const client = workspace.client;
      const read: Read = client ? (fn) => fn(client) : workspace.act;
      tracker = new PieceTracker((fromIndex) => read((c) => c.transcribing({ meetingId: id, fromIndex })), pollMs ? { pollMs } : {});
      const t = tracker;
      unsubscribe = workspace.subscribe?.((event) => t.onEvent(event, id));

      // The voices, from the samples once every piece is made; they outlive the dialog once the transcript is in.
      let encoded: () => void = () => undefined;
      const allEncoded = new Promise<void>((resolve) => (encoded = resolve));
      const voices = new Promise<VoicesResult>((resolve) => {
        // A failure stays on the meeting's page, which offers to try again from the saved recording.
        // Once over, a message the worker had already sent can't bring the job back.
        let over = false;
        const end = (result: VoicesResult) => {
          if (over) return;
          over = true;
          w.terminate();
          if ("error" in result) setVoicesJob(id, result.error ? { meetingId: id, error: result.error } : null);
          resolve(result);
        };
        // A run given up before the transcript is in names no voices: its job goes, even where the voices were done.
        const cancel = () => {
          end({ error: null });
          setVoicesJob(id, null);
        };
        stopVoices = cancel;
        setVoicesJob(id, { meetingId: id, step: "Loading the voice models", fraction: 0.1, cancel });
        w.onmessage = (e: MessageEvent<FromSpeech>) => {
          if (over) return;
          const m = e.data;
          if (m.type === "progress") setVoicesJob(id, { meetingId: id, ...voicesStep(m), cancel });
          else if (m.type === "done") end({ turns: m.turns });
          else if (m.type === "error") end({ error: m.error });
        };
        w.onerror = (e) => end({ error: e.message || "the voice models stopped" });
        void allEncoded.then(() => {
          if (over) return;
          if (!live()) return cancel();
          w.postMessage({ type: "voices", audio } satisfies ToSpeech, [audio.buffer]);
        });
      });
      const pieces = ahead(encodePieces(audio, encoder, bounds), { onEnd: encoded });
      const total = () => Math.max(bounds.length, pieces.made());
      setRun({ step: "transcribe", fraction: 0, count: { done: 0, total: total() } });
      const result = await sendPieces(
        pieces,
        total,
        (piece) =>
          workspace.act((c) =>
            c.transcribePiece({ meetingId: id, index: piece.index, startMs: piece.startMs, mime: piece.mime, audio: toBase64Url(piece.bytes), language }),
          ),
        (piece, actionId) => t.wait(piece.index, actionId),
        {
          stopped: () => !live(),
          onProgress: (done, all) => live() && setRun({ step: "transcribe", fraction: done / all, count: { done, total: all } }),
        },
      );
      unsubscribe?.();
      unsubscribe = undefined;
      if (!live()) throw new Cancelled();
      const gaps = describeFailures(result, total());
      if (result.lines === 0) throw new Error(gaps ?? "No speech was found in this recording.");

      // The transcript is in: the voices name its lines whenever they land, so a slow laptop holds nothing up.
      worker.current = null;
      stopRun.current = null;
      void nameVoices(voices, read, workspace.act, id).catch(() => undefined);
      step("save", 0.1);
      const lines = await allLines(read, id);
      meeting.note = "The transcript is saved";
      await finish(meeting, lines, live, step, [gaps, SPEAKERS_LATER].filter(Boolean).join(" "));
    } catch (e) {
      await fail(e, live);
    } finally {
      unsubscribe?.();
      tracker?.stop();
    }
  };

  const steps = cloud ? CLOUD_STEPS : STEPS;
  const currentIndex = run ? steps.findIndex((s) => s.id === run.step) : -1;

  return (
    <dialog
      ref={ref}
      className="dialog upload-dialog"
      aria-labelledby="upload-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      data-testid="upload-dialog"
    >
      <div className="dialog-body">
        <div className="upload-head">
          <h2 id="upload-title">Upload a recording</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={close} disabled={busy}>
            <Icon name="x" />
          </button>
        </div>
        {!elsewhere && (
          <p className="empty upload-lede">
            {cloud
              ? "Transcribed by Cloud AI, with the voices told apart on this laptop."
              : "Transcribed on this laptop, with the voices told apart. The models download once and stay in the browser."}
          </p>
        )}

        {!busy && !elsewhere && (
          <>
            <label
              className={`upload-drop${dragging ? " dragging" : ""}${file ? " has-file" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                pick(e.dataTransfer.files[0]);
              }}
            >
              <input
                type="file"
                accept={ACCEPT}
                className="visually-hidden"
                onChange={(e) => pick(e.target.files?.[0])}
                data-testid="upload-file"
              />
              <span className="upload-drop-icon" aria-hidden="true">
                {file ? <Icon name="wave" size={20} /> : <Upload size={20} />}
              </span>
              {file ? (
                <span className="upload-file">
                  <span className="upload-file-name">{file.name}</span>
                  <span className="dim">{formatBytes(file.size)} · choose another</span>
                </span>
              ) : (
                <span className="upload-file">
                  <span className="upload-file-name">Drop a recording here, or browse</span>
                  <span className="dim">mp3, m4a, wav, webm, ogg or mp4 · up to 3 hours</span>
                </span>
              )}
            </label>

            <section className="upload-section" aria-labelledby="upload-transcription">
              <h3 id="upload-transcription" className="upload-section-title">
                Transcription
              </h3>
              <div className="upload-options">
                <div className="upload-field">
                  <span className="upload-field-label" id="upload-engine-label">
                    Engine
                  </span>
                  <div className="segmented upload-engine" role="radiogroup" aria-labelledby="upload-engine-label" data-testid="upload-engine">
                    {(["local", "cloud"] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        role="radio"
                        aria-checked={(v === "cloud") === cloud}
                        className={(v === "cloud") === cloud ? "active" : ""}
                        disabled={v === "cloud" && !CLOUD_AI_READY}
                        title={v === "cloud" && !CLOUD_AI_READY ? "Cloud AI is coming soon" : undefined}
                        onClick={() => setEngine(v)}
                        data-testid={`upload-engine-${v}`}
                      >
                        <Icon name={v === "local" ? "monitor" : "sparkle"} size={12} /> {v === "local" ? "This laptop" : "Cloud AI"}
                        {v === "cloud" && !CLOUD_AI_READY && <span className="soon-tag">Coming soon</span>}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="upload-field">
                  <label className="upload-field-label" htmlFor="upload-language">
                    Language
                  </label>
                  <select id="upload-language" value={language} onChange={(e) => setLanguage(e.target.value)} data-testid="upload-language">
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>
                {cloud && (
                  <div className="upload-about" data-testid="upload-cloud">
                    <p className="upload-summary" data-testid="upload-summary">
                      {CLOUD_SUMMARY}
                    </p>
                  </div>
                )}
                {!cloud && (
                <div className="upload-field">
                  <span className="upload-field-label" id="upload-model-label">
                    Model
                  </span>
                  {!device || !plan ? (
                    <span className="dim upload-checking" data-testid="upload-device">
                      Checking this device…
                    </span>
                  ) : !plan.ok ? (
                    <span className="upload-blocked" data-testid="upload-device" role="status">
                      <Icon name="x" size={14} />
                      <span>
                        <span className="upload-check-label">This device can&apos;t transcribe recordings</span>
                        <span className="dim">{plan.reason}</span>
                      </span>
                    </span>
                  ) : (
                    <ModelPicker options={plan.options} value={tier!} recommended={plan.recommended} onChange={choose} labelledBy="upload-model-label" />
                  )}
                </div>
                )}
                {!cloud && device && plan?.ok && option && (
                  <div className="upload-about" data-testid="upload-device">
                    {option.warning && (
                      <p className="upload-warn" data-testid="upload-warning">
                        <Icon name="alert" size={14} />
                        {option.warning}
                      </p>
                    )}
                    <p className="upload-summary" data-testid="upload-summary">
                      {summary(option, voicesMissing ?? true)}
                    </p>
                    <p className="upload-device-line dim">
                      <Icon name="monitor" size={13} />
                      <span>
                        This device: {describeDevice(device)}
                      </span>
                    </p>
                  </div>
                )}
              </div>
            </section>

            <div className="upload-options">
              <label className={`upload-check${audioRefusal ? " disabled" : ""}`}>
                <span>
                  <span className="upload-check-label">Keep the audio for playback</span>
                  <span className="dim">
                    {audioRefusal ?? `Saved in this workspace for everyone to play back. Recordings up to ${formatBytes(MAX_AUDIO_BYTES)} are kept; larger ones are transcribed only.`}
                  </span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={keepAudio && !audioRefusal}
                  disabled={!!audioRefusal}
                  onChange={(e) => setKeepAudio(e.target.checked)}
                />
              </label>
            </div>
          </>
        )}

        {busy && run && (
          <div className="upload-progress" aria-live="polite">
            <div
              className="upload-bar"
              role="progressbar"
              aria-label="Upload progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(overall(run, cloud ? "cloud" : "local") * 100)}
            >
              <span style={{ width: `${Math.max(2, overall(run, cloud ? "cloud" : "local") * 100)}%` }} />
            </div>
            <ol className="upload-steps">
              {steps.map((s, i) => {
                const state = i < currentIndex ? "done" : i === currentIndex ? "active" : "todo";
                const counting = state === "active" && s.id === "transcribe" && run.count;
                const preparing = state === "active" && s.preparing && !!run.bytes?.total && run.bytes.loaded >= run.bytes.total;
                return (
                  <li key={s.id} className={`upload-step ${state}`}>
                    <span className="upload-step-mark" aria-hidden="true">
                      {state === "done" ? <Icon name="check" size={12} /> : null}
                    </span>
                    <span data-testid={counting ? "upload-cloud-progress" : undefined}>
                      {counting ? `Cloud AI is transcribing · ${run.count!.done} of ${run.count!.total}` : preparing ? s.preparing : s.label}
                    </span>
                    {state === "active" && !counting && !preparing && (s.id === "load" || s.id === "transcribe" || s.id === "voices" || s.id === "diarize") && (
                      <span className="dim mono">{run.bytes && run.bytes.total ? formatDownload(run.bytes) : `${Math.round(run.fraction * 100)}%`}</span>
                    )}
                    {state === "active" && (
                      <span
                        className="upload-step-bar"
                        role="progressbar"
                        aria-label={s.label}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(run.fraction * 100)}
                      >
                        <span style={{ width: `${Math.max(2, run.fraction * 100)}%` }} />
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
            {(run.step === "load" || run.step === "voices") && (
              <p className="dim upload-note">The first upload downloads the models once; later uploads start at once.</p>
            )}
          </div>
        )}

        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        {saved && !busy && (
          <p className="upload-saved" role="status">
            {saved.note}
          </p>
        )}

        {elsewhere ? (
          <div className="upload-elsewhere" data-testid="upload-elsewhere">
            <p className="upload-saved" role="status">
              {elsewhere.holder
                ? `This recording is already attached to "${elsewhere.holder.title}" (${formatWhen(elsewhere.holder.startedAt)}).`
                : "This recording is already attached to another meeting."}
            </p>
            <div className="row end upload-actions upload-choices">
              <button type="button" className="btn ghost" disabled={moving} onClick={() => onDone(elsewhere.meetingId)}>
                Keep transcript only
              </button>
              {elsewhere.holder && (
                <button type="button" className="btn" disabled={moving} onClick={() => onDone(elsewhere.other)}>
                  Open that meeting
                </button>
              )}
              {elsewhere.mine && (
                <button type="button" className="btn primary" disabled={moving} onClick={() => void moveHere(elsewhere)}>
                  Move it to this meeting
                </button>
              )}
            </div>
          </div>
        ) : (
        <div className="row end upload-actions">
          {busy ? (
            <button type="button" className="btn ghost" onClick={cancel}>
              Cancel
            </button>
          ) : (
            <>
              <button type="button" className="btn ghost" onClick={close}>
                Close
              </button>
              {unsaved && (
                <button type="button" className="btn" onClick={() => void resave()} data-testid="upload-resave">
                  Retry saving
                </button>
              )}
              {saved ? (
                // Part of it is in the workspace already: open that, rather than make a second meeting.
                <button type="button" className="btn primary" onClick={() => onDone(saved.meetingId)} data-testid="upload-open">
                  Open the meeting
                </button>
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  disabled={!file || (!cloud && plan !== null && !plan.ok)}
                  onClick={() => void transcribe()}
                  data-testid="upload-start"
                >
                  <Upload size={16} aria-hidden="true" /> Transcribe
                </button>
              )}
            </>
          )}
        </div>
        )}
      </div>
      {/* The model download question opens over this dialog. */}
      {consent.dialog}
    </dialog>
  );
}
