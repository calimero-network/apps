/** What the extension's parts say to each other, and what they keep. */
import { buildFlag } from "./billing";
import type { Platform } from "./platform";
import type { Speaker } from "./queue";
import type { Capabilities, TierId } from "./tiers";
import type { Notes, NotesModelId, NotesSetting } from "./notes";

export interface Settings {
  tier: TierId | "auto";
  /** BCP 47 code, or "" to detect. */
  language: string;
  mic: boolean;
  /** A development page to sign in on instead of Cloud's (e.g. http://localhost:5173). */
  pageOverride: string;
  /** Add the action items found in the transcript when a meeting ends. */
  autoActions: boolean;
  /**
   * Experimental: a small model on this laptop (WebGPU) writes a summary and the
   * action items. Off by default; off, or with no GPU, action items come from
   * phrase matching and there is no summary.
   */
  smartNotes: boolean;
  /** Which model Smart notes use (when on). */
  notesModel: NotesSetting;
  /**
   * Who writes Smart notes: `local`, a model on this laptop (`notesModel`), or
   * `cloud`, Cloud AI through the workspace's contract (`analyzeWithAi`):
   * nothing to download, the transcript is sent to Cloud AI. Needs the
   * organization to have approved Cloud AI for Sylence.
   */
  notesEngine?: "local" | "cloud" | "nearai";
  /**
   * Who transcribes the call: `local`, the speech model on this laptop (`tier`),
   * or `cloud`, Cloud AI live through the workspace's contract
   * (`transcribePiece`), with nothing to download. Unset, it follows
   * `notesEngine` (Cloud AI when the notes are written by Cloud AI).
   */
  transcription?: "local" | "cloud";
  /** Name each line after who was talking, read from the call page. */
  speakerNames: boolean;
  /**
   * After Stop, the best speech model goes over the whole recording again and
   * its transcript replaces the live one (lib/improve.ts). Needs WebGPU.
   */
  improveAfterCall: boolean;
  /**
   * When recording starts, post a short note in the call's chat saying it is
   * recorded with Sylence. Posted on every start while on; the switch sits
   * with the developer settings, and turning developer mode off keeps it.
   */
  announceRecording: boolean;
  /** Shows the sign-in page setting and diagnostics (off: hidden). On by itself when a page is set. */
  developer?: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  tier: "auto",
  language: "en",
  mic: true,
  pageOverride: "",
  autoActions: true,
  smartNotes: true,
  notesModel: "auto",
  notesEngine: "local",
  speakerNames: true,
  improveAfterCall: true,
  announceRecording: false,
};

export interface Workspace {
  appId: string;
  name: string;
  /** The organization the workspace is in (where the recorder's name is). */
  org?: string;
}

export interface AuthState {
  accountId: string;
  session: { accountId: string; sessionToken: string; expiresAt: number; refreshToken: string };
  nodeUrl: string;
  nodes: string[];
  /** The page signed in on: where links go. */
  page: { origin: string; version: string | null };
  workspace: Workspace | null;
}

export interface Line {
  speaker: Speaker;
  /** Who said it, from the call page; "" when unknown. */
  name?: string;
  text: string;
  startMs: number;
}

export type Phase = "idle" | "starting" | "loading-model" | "recording" | "stopping" | "improving" | "notes" | "saved" | "error";

export interface ModelProgress {
  /** 0–1 over every file. */
  fraction: number;
  file: string;
}

export interface RecorderStatus {
  phase: Phase;
  tier: TierId | null;
  meeting: { id: string; appId: string; title: string; platform: Platform; startedAt: number } | null;
  model: ModelProgress | null;
  /** The last few lines, for the popup. */
  lines: Line[];
  pending: number;
  uploadError: string | null;
  /** Something the person should know (the model was stepped down…). */
  notice: string | null;
  error: string | null;
  /** The saved meeting's page. */
  link: string | null;
  /** Action items added from the transcript when it ended. */
  actions?: number;
  /** While the notes are written: the model's download, then the parts done. */
  notes?: { model: NotesModelId; fraction: number; step: "download" | "write" } | null;
  /** The notes model wrote the summary (and the action items). */
  wroteSummary?: boolean;
  /** The call's recording: saved to the workspace for playback, or why not. */
  audio?: { kept: true } | { kept: false; why: string } | null;
  /** Where speaker names come from while recording: the reader that found one, and how many people the page shows. */
  speakers?: { via: string | null; participants: number; self: string | null } | null;
  /** While the transcript is redone after the call: the model's download, then the share of the recording done. */
  improve?: { step: "download" | "transcribe"; fraction: number } | null;
  /** The transcript was redone after the call; or why it was not, when it was tried. */
  improved?: { done: true } | { done: false; why: string } | null;
  /** Who found the action items: the notes model, or phrase matching (with why). */
  notesBy?: { kind: "model"; model: NotesModelId } | { kind: "phrases"; why: string } | { kind: "cloud"; queued: number } | null;
  /** The call looks over (its ended screen, or the tab left it): the popup asks whether to stop. */
  callEnded?: boolean;
  /** After Stop: the call's recording is being uploaded to the workspace. */
  savingAudio?: boolean;
  /** Who transcribes this recording: Cloud AI live, or the speech model on this laptop. */
  engine?: "cloud" | "local" | null;
  /**
   * Cloud AI stopped transcribing this call, and why (in words): the popup
   * offers the laptop's speech model for the rest of it.
   */
  cloudStopped?: string | null;
  /** Stretches Cloud AI could not transcribe in this call. */
  cloudLost?: number;
}

/**
 * A finished call not yet all in the workspace: what is left to send, and when
 * the service worker tries again. Kept in `local` by meeting until it is done.
 */
export interface Unsaved {
  /** The account that recorded it: only that account can save it. */
  accountId: string | null;
  appId: string;
  meetingId: string;
  title: string;
  durationMs: number;
  /** `endMeeting` is still to be sent. */
  end: boolean;
  /** The call's recording waits in the audio store (lib/callAudio.ts). */
  audio: boolean;
  /** Lines waiting in the meeting's queue. */
  lines: number;
  failures: number;
  /** When it is tried again (ms since the epoch); 0 while a try runs. */
  retryAt: number;
  lastError: string | null;
  /**
   * A second pass appended from segment `base`: drop the live lines before it
   * (`keep: "improved"`, unless they were edited) or its own from it on.
   */
  improve?: { base: number; keep: "improved" | "live" } | null;
}

export const IDLE: RecorderStatus = {
  phase: "idle",
  tier: null,
  meeting: null,
  model: null,
  lines: [],
  pending: 0,
  uploadError: null,
  notice: null,
  error: null,
  link: null,
};

/** Storage keys. `local` survives restarts; `session` lasts while the browser runs. */
export const KEYS = {
  settings: "sylence:settings",
  auth: "sylence:auth",
  /** Each meeting's transcript queue (lib/queue.ts), under this + its id. */
  queue: "sylence:queue:",
  /** Finished calls not yet saved, by meeting id ({@link Unsaved}). */
  unsaved: "sylence:unsaved",
  status: "sylence:status",
  transcript: "sylence:transcript",
  micGranted: "sylence:mic-granted",
  /** Why the extension signed itself out, for the signed-out screen. */
  signedOutReason: "sylence:signed-out-reason",
  /** Who talked when, during the recording (lib/speakers.ts). */
  speakers: "sylence:speakers",
  /** The call's pieces on their way to Cloud AI (lib/cloudLive.ts); each piece's audio is under `cloudPiece` + its index. */
  cloud: "sylence:cloud",
  cloudPiece: "sylence:cloud-piece:",
  /** The settings migrations this install has had ({@link SETTINGS_VERSION}). */
  settingsVersion: "sylence:settings-version",
  /** What the laptop can do, as the offscreen page last measured it: a restarted worker still knows. */
  caps: "sylence:caps",
} as const;

/**
 * Settings migrations, run once per install by the service worker.
 * 1: the recording notice is turned off once for every install; after that
 * the person's choice stands.
 */
export const SETTINGS_VERSION = 1;

/** Popup / side panel → service worker. */
export type Request =
  | {
      type: "signIn";
      intent?: "create" | "signup";
      workspace?: { name: string; self: string };
      account?: { name: string; label: string; ws: string };
    }
  | { type: "signOut" }
  | { type: "listWorkspaces" }
  | { type: "checkSession" }
  | { type: "chooseWorkspace"; workspace: Workspace }
  /**
   * Opens the web app at the release its host serves now (on a workspace, when
   * given; with `action: "delete"`, on that workspace's delete dialog).
   */
  | { type: "openWebApp"; appId?: string; action?: "delete" | "credits" }
  | { type: "start"; tabId: number }
  | { type: "stop" }
  | { type: "keepRecording" }
  | { type: "dismiss" }
  /** Try saving every finished call not saved yet, now. */
  | { type: "retrySaving" }
  | { type: "preload"; tier: TierId }
  /** Cloud AI stopped for this call: transcribe the rest on this laptop. */
  | { type: "useLaptopSpeech" }
  | { type: "preloadNotes"; model: NotesModelId };

export type Reply<T = unknown> = { ok: true; value: T } | { ok: false; error: string };

/** Service worker → offscreen page. */
export type OffscreenCommand =
  | { target: "offscreen"; type: "capture"; streamId: string; meetingId: string; mic: boolean; tier: TierId | null; language: string; engine?: "cloud" | "local" }
  /** Cloud AI stopped for the call: no more pieces; speech is held for the laptop's model, if the person wants it. */
  | { target: "offscreen"; type: "cloudStopped" }
  /** The rest of the call is transcribed by `tier` on this laptop. */
  | { target: "offscreen"; type: "localSpeech"; tier: TierId }
  | { target: "offscreen"; type: "stop" }
  | { target: "offscreen"; type: "preload"; tier: TierId }
  | { target: "offscreen"; type: "caps" }
  | { target: "offscreen"; type: "preloadNotes"; model: NotesModelId }
  | { target: "offscreen"; type: "notes"; model: NotesModelId; lines: { seq: number; speaker: string; name?: string; text: string }[] }
  | { target: "offscreen"; type: "improve"; language: string };

/** Offscreen page → service worker (and the popup, for levels). */
export type OffscreenEvent =
  | { source: "offscreen"; type: "segment"; speaker: Speaker; startMs: number; endMs: number; text: string; startedAt?: number }
  /** A stretch of speech for Cloud AI, encoded (`audio` is base64url). */
  | { source: "offscreen"; type: "piece"; speaker: Speaker; startMs: number; endMs: number; mime: string; audio: string; startedAt?: number }
  | { source: "offscreen"; type: "model"; tier: TierId; state: "loading" | "ready" | "error"; progress?: ModelProgress; error?: string }
  | { source: "offscreen"; type: "levels"; you: number; others: number }
  | { source: "offscreen"; type: "stepDown"; from: TierId; to: TierId }
  | { source: "offscreen"; type: "drained"; durationMs: number }
  | { source: "offscreen"; type: "captureError"; message: string }
  | { source: "offscreen"; type: "notice"; message: string }
  | { source: "offscreen"; type: "log"; message: string }
  | { source: "offscreen"; type: "tick" }
  | { source: "offscreen"; type: "notesProgress"; model: NotesModelId; fraction: number; step: "download" | "write" }
  | { source: "offscreen"; type: "notes"; notes: Notes }
  | { source: "offscreen"; type: "notesError"; error: string }
  | { source: "offscreen"; type: "improveProgress"; step: "download" | "transcribe"; fraction: number }
  | { source: "offscreen"; type: "improved"; startedAt: number; lines: { speaker: Speaker; startMs: number; endMs: number; text: string }[] }
  | { source: "offscreen"; type: "improveError"; error: string };

export type { Capabilities };

/** The call page's speaker reader: the call's ended screen is showing. */
export interface CallEndedEvent {
  source: "speakers";
  type: "ended";
  at: number;
  platform: Platform;
}

/** The call page's speaker reader (src/content/speakers.ts) → service worker. */
export interface SpeakersEvent {
  source: "speakers";
  type: "speakers";
  at: number;
  platform: Platform;
  speaking: string[];
  participants: string[];
  self: string | null;
  /** Meet: the signed-in Google account's name (names the recorder's own lines only). */
  account?: string | null;
  via: string | null;
  /** Meet: which source named the recorder (`self`), for the developer log. */
  selfVia?: string | null;
  /** The call tab is in the background (the person is presenting another tab or window). */
  hidden?: boolean;
}

/** Meet: nothing on the page named the recorder; what the reader saw, for the developer log (lib/speakers: meetSelfProbe). */
export interface SelfProbeEvent {
  source: "speakers";
  type: "selfProbe";
  at: number;
  platform: Platform;
  probe: string;
}

/**
 * Whether Cloud AI can be chosen for Smart notes and transcription: the build's
 * `VITE_SYLENCE_CLOUD_AI`. Off by default: both run on this laptop (also where `cloud`
 * was kept), and Settings shows Cloud AI as coming soon.
 */
export const CLOUD_AI_READY = buildFlag("VITE_SYLENCE_CLOUD_AI");

/** Whether Smart notes go to Cloud AI ("nearai" is what earlier versions kept for it). */
export const usesCloudAi = (s: Pick<Settings, "notesEngine">): boolean =>
  CLOUD_AI_READY && (s.notesEngine === "cloud" || s.notesEngine === "nearai");

/** Whether calls are transcribed live by Cloud AI: the setting, else Cloud AI when it writes the notes. */
export const transcribesWithCloud = (s: Pick<Settings, "notesEngine" | "transcription">): boolean =>
  CLOUD_AI_READY && (s.transcription ?? (usesCloudAi(s) ? "cloud" : "local")) === "cloud";
