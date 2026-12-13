/**
 * The service worker: signs in through the served page, starts and stops
 * recordings, and sends the transcript to the workspace. Capture and speech
 * recognition run in the offscreen document (a service worker has no media
 * or audio); the transcript queue lives here and in `chrome.storage.local`, so
 * a restarted worker carries on with what was waiting. With Cloud AI, the
 * offscreen page encodes each stretch of speech and the pieces go to the
 * workspace's contract from here (lib/cloudLive.ts), kept the same way.
 */
import { pickWorkspaces, type AppRow } from "../lib/workspaces";
import { AppError } from "@calimero-network/mero-js";
import { audioParts, callAudioBytes, dropCallAudio, readCallAudio, unkeptCallAudio } from "../lib/callAudio";
import { APPS_DOMAIN, PACKAGE, creditsLink, deleteWorkspaceLink, latestVersion, meetingLink, servedPage, isLocalPage, workspaceLink } from "../lib/appHost";
import { leftCall } from "../lib/callEnded";
import { callNoticeText, postCallNotice, type NoticeReport } from "../lib/callNotice";
import { findActions, type TranscriptLine } from "../lib/actionItems";
import { CLOUD_AI_MODEL, actionsToAdd, notesModelFor, type Notes, type NotesModelId } from "../lib/notes";
import { CREATE_SIGNED_IN_WINDOW, CREATE_WINDOW, openAuthWindow, focusAuthWindow } from "../lib/authWindow";
import { newHandoff, openHandoff, signInUrl, type SignInIntent, type NewWorkspace, type NewAccount } from "../lib/handoff";
import {
  DEFAULT_SETTINGS,
  IDLE,
  KEYS,
  SETTINGS_VERSION,
  CLOUD_AI_READY,
  keptEngine,
  usesCloudAi,
  type AuthState,
  type Line,
  type OffscreenCommand,
  type OffscreenEvent,
  type RecorderStatus,
  type Reply,
  type Request,
  type Settings,
  type SelfProbeEvent,
  type SpeakersEvent,
  type Unsaved,
  type Workspace,
} from "../lib/messages";
import { detectPlatform, meetingTitle, meetingUrl, type Platform } from "../lib/platform";
import { UploadQueue, type QueueState, type QueueStore, type QueuedSegment } from "../lib/queue";
import { describe, detail, isSignedOut, withClient } from "../lib/session";
import { backoff, isPermanent, isTransient, mayBeGone, withKeyedTries, withTries } from "../lib/retry";
import { read, write } from "../lib/storage";
import { log } from "../lib/diagnostics";
import { resolveTier, TIERS, TIER_ORDER, type Capabilities, type TierId, canImproveAfterCall, tierBlock } from "../lib/tiers";
import { CloudQueue, type CloudNode, type CloudState, type CloudStore } from "../lib/cloudLive";
import { nameFor, pushChange, type SpeakerChange } from "../lib/speakers";
import type { SegmentView } from "../generated/client";

const OFFSCREEN = "offscreen.html";
const RETRY_ALARM = "sylence-save"; // wakes the worker to try saving finished calls again
const MAX_RETRY_MS = 15 * 60_000; // the longest wait between tries to save a finished call
const MIN_ALARM_MS = 30_000; // Chrome's shortest alarm
const LEGACY_QUEUE = "sylence:queue"; // the one queue older versions kept
/** The meeting's `model` when Cloud AI transcribes it, as an upload transcribed by Cloud AI says. */
const CLOUD_SPEECH_MODEL = "Cloud AI";
const TRANSCRIPT_LIMIT = 5_000;

// ── state ────────────────────────────────────────────────────────────────────

let migrated: Promise<void> | null = null;
/** Runs the settings migrations this install hasn't had yet, once (see SETTINGS_VERSION). */
function migrateSettings(): Promise<void> {
  migrated ??= (async () => {
    const version = (await read<number>("local", KEYS.settingsVersion)) ?? 0;
    if (version >= SETTINGS_VERSION) return;
    const stored = await read<Settings>("local", KEYS.settings);
    if (stored) {
      const next: Settings = { ...stored };
      // 1: the recording notice starts off for everyone, whatever was kept before.
      if (version < 1) next.announceRecording = false;
      // 2: one engine for the whole call, from the one that transcribed; the local model sizes stay.
      if (version < 2) {
        next.engine = keptEngine(stored);
        delete next.notesEngine;
        delete next.transcription;
      }
      await write("local", KEYS.settings, next);
    }
    await write("local", KEYS.settingsVersion, SETTINGS_VERSION);
    await log(`settings: migrated to version ${SETTINGS_VERSION}`);
  })().catch((e: unknown) => {
    migrated = null;
    throw e;
  });
  return migrated;
}

const settings = async (): Promise<Settings> => {
  await migrateSettings();
  return { ...DEFAULT_SETTINGS, ...(await read<Settings>("local", KEYS.settings)) };
};
const auth = () => read<AuthState>("local", KEYS.auth);
const saveAuth = (a: AuthState | null) => write("local", KEYS.auth, a);
const status = async (): Promise<RecorderStatus> => (await read<RecorderStatus>("session", KEYS.status)) ?? IDLE;

let statusWrite: Promise<void> = Promise.resolve();
/** Status changes, one after the other (events arrive faster than storage writes). */
function setStatus(change: (s: RecorderStatus) => RecorderStatus): Promise<void> {
  statusWrite = statusWrite.then(async () => write("session", KEYS.status, change(await status())));
  return statusWrite;
}

const queueStore = (meetingId: string): QueueStore => ({
  load: () => read<QueueState>("local", KEYS.queue + meetingId),
  save: (s) => write("local", KEYS.queue + meetingId, s),
});

/**
 * Every call to the node, one at a time, each with the session as the last
 * one left it: a refresh token works once, so two calls refreshing at the
 * same moment would sign the person out.
 */
let nodeLock: Promise<unknown> = Promise.resolve();
function onNode<T>(
  work: Parameters<typeof withClient<T>>[2],
  appId?: string,
): Promise<T> {
  const run = async () => {
    const a = await auth();
    if (!a) throw new Error("Sign in first.");
    const workspace = appId ? { appId, name: a.workspace?.name ?? "" } : a.workspace;
    try {
      return await withClient({ ...a, workspace }, async (next) => saveAuth({ ...next, workspace: a.workspace }), work);
    } catch (e) {
      if (isSignedOut(e)) {
        await saveAuth(null);
        await write("session", KEYS.signedOutReason, "Your session ended or the account no longer exists. Sign in again.");
      }
      throw e;
    }
  };
  const result = nodeLock.then(run, run);
  nodeLock = result.catch(() => undefined);
  return result;
}

async function send(appId: string, meetingId: string, batch: QueuedSegment[]): Promise<void> {
  await onNode((_client, app) => app.appendSegments({ meetingId, segments: batch }), appId);
}

// ── Cloud AI, live ───────────────────────────────────────────────────────────

const cloudStore: CloudStore = {
  load: () => read<CloudState>("local", KEYS.cloud),
  save: (s) => write("local", KEYS.cloud, s),
  putAudio: (i, audio) => write("local", `${KEYS.cloudPiece}${i}`, audio),
  getAudio: (i) => read<string>("local", `${KEYS.cloudPiece}${i}`),
  dropAudio: (i) => write("local", `${KEYS.cloudPiece}${i}`, null),
};

const cloudNode: CloudNode = {
  send: (st, p) =>
    onNode(
      (_c, app) =>
        app.transcribePiece({
          meetingId: st.meetingId,
          index: p.index,
          startMs: p.startMs,
          mime: p.mime,
          audio: p.audio,
          language: /^[a-z]{2,3}$/.test(p.language) ? p.language : "",
          speaker: p.speaker,
        }),
      st.appId,
    ),
  read: (st, fromIndex) => onNode((_c, app) => app.transcribing({ meetingId: st.meetingId, fromIndex }), st.appId),
  landed: (st, piece) => nameLanded(st, piece),
};

/**
 * A piece's lines are stored: each gets the name the call page showed for
 * that moment, as the laptop's lines do (`lineName`), and shows in the popup
 * and the side panel. Lines with no name keep You / Others.
 */
async function nameLanded(st: Readonly<CloudState>, piece: { index: number; speaker: "you" | "others"; lines: number }): Promise<void> {
  if (piece.lines === 0) return;
  const first = piece.index * 100;
  const page = await onNode((_c, app) => app.transcript({ meetingId: st.meetingId, fromSeq: first, limit: 100 }), st.appId);
  const mine = page.segments.filter((l) => l.seq < first + 100);
  const names: { seq: number; name: string }[] = [];
  const shown: Line[] = [];
  for (const l of mine) {
    const name = (await lineName(piece.speaker, st.startedAt || undefined, l.startMs, l.endMs)).slice(0, 100);
    if (name && name !== l.name) names.push({ seq: l.seq, name });
    shown.push({ speaker: piece.speaker, name: name || l.name, text: l.text, startMs: l.startMs });
  }
  if (names.length) await onNode((_c, app) => app.nameSegments({ meetingId: st.meetingId, names }), st.appId);
  if (!shown.length) return;
  const lines = (await read<Line[]>("session", KEYS.transcript)) ?? [];
  const all = [...lines, ...shown].sort((a, b) => a.startMs - b.startMs).slice(-TRANSCRIPT_LIMIT);
  await write("session", KEYS.transcript, all);
  await setStatus((s) => ({ ...s, lines: [...s.lines, ...shown].sort((a, b) => a.startMs - b.startMs).slice(-6) }));
}

let cloud: CloudQueue | null = null;
async function currentCloud(): Promise<CloudQueue | null> {
  cloud ??= await CloudQueue.restore(cloudStore, cloudNode);
  return cloud;
}

/** The notification that offers the laptop's speech model once Cloud AI stopped for a call. */
export const CLOUD_STOPPED_NOTIFICATION = "sylence-cloud-stopped";

/** Sends what waits for Cloud AI and reads how the pieces out went; tells the person once if Cloud AI stopped. */
async function pumpCloud(force = false): Promise<void> {
  const q = await currentCloud();
  if (!q) return;
  await q.pump(force);
  const snap = q.snapshot;
  const s = await status();
  if (snap.stopped && !s.cloudStopped && s.engine === "cloud") await onCloudStopped(snap.stopped);
  if (snap.lastError) await log(`cloud: ${q.pending} waiting, last error: ${snap.lastError}`);
  await setStatus((st) => ({ ...st, cloudLost: snap.lost }));
}

/**
 * Cloud AI refused the call for good (not approved, no access, the month's
 * allowance used): no more pieces, and the person is asked whether the rest
 * of the call is transcribed on this laptop instead. Nothing downloads unless
 * they say yes.
 */
async function onCloudStopped(why: string): Promise<void> {
  await log(`cloud: stopped (${why})`);
  await setStatus((st) => ({ ...st, cloudStopped: why }));
  await toOffscreen({ target: "offscreen", type: "cloudStopped" }).catch(() => undefined);
  try {
    await chrome.notifications?.create(CLOUD_STOPPED_NOTIFICATION, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
      title: "Cloud AI stopped transcribing this call",
      message: `${why} Transcribe the rest of the call on this laptop?`,
      buttons: [{ title: "Use this laptop" }],
      requireInteraction: true,
      priority: 2,
    });
  } catch (e) {
    await log(`cloud: no notification (${describe(e)})`);
  }
}

/** The speech model for the rest of a call Cloud AI stopped on: one already here, else the smallest English one. */
function fallbackTier(caps: Capabilities | null): TierId {
  const here = TIER_ORDER.filter((t) => (caps?.cached ?? []).includes(t) && !(caps && tierBlock(t, caps)));
  return here.at(-1) ?? "ultralight";
}

/** The person chose this laptop for the rest of the call. */
async function switchToLaptopSpeech(): Promise<void> {
  const s = await status();
  if ((s.phase !== "recording" && s.phase !== "loading-model") || s.engine !== "cloud") return;
  const tier = fallbackTier(await knownCaps());
  // The laptop's lines are numbered after every piece Cloud AI may still store.
  const c = await currentCloud();
  const q = await currentQueue();
  if (c && q) await q.reserve(c.nextSeq);
  await log(`cloud: the rest of the call on this laptop (${tier})`);
  await setStatus((st) => ({ ...st, engine: "local", tier, cloudStopped: null, notice: `The rest of the call is transcribed on this laptop by ${TIERS[tier].name}.` }));
  await chrome.notifications?.clear?.(CLOUD_STOPPED_NOTIFICATION)?.catch?.(() => undefined);
  await toOffscreen({ target: "offscreen", type: "localSpeech", tier });
}

/** The queue of the meeting being recorded; a finished meeting's belongs to its saving. */
let queue: UploadQueue | null = null;
async function currentQueue(): Promise<UploadQueue | null> {
  if (queue) return queue;
  const s = await status();
  const live = s.phase === "starting" || s.phase === "loading-model" || s.phase === "recording" || s.phase === "stopping";
  if (!live || !s.meeting) return null;
  queue = await UploadQueue.restore(queueStore(s.meeting.id), send);
  return queue;
}

async function flushQueue(force = false): Promise<void> {
  const q = await currentQueue();
  if (!q) return;
  await q.flush(force);
  const snap = q.snapshot;
  if (snap.lastError) await log(`upload: ${snap.pending.length} waiting, last error: ${snap.lastError}`);
  await setStatus((s) => ({ ...s, pending: snap.pending.length, uploadError: snap.lastError }));
}

// ── offscreen document ───────────────────────────────────────────────────────

async function hasOffscreen(): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN)],
  });
  return contexts.length > 0;
}

async function ensureOffscreen(): Promise<void> {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN,
    reasons: [chrome.offscreen.Reason.USER_MEDIA, chrome.offscreen.Reason.AUDIO_PLAYBACK],
    justification: "Record the meeting tab and microphone, keep the call audible, and transcribe speech on this device.",
  });
}

async function closeOffscreen(): Promise<void> {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument();
}

function toOffscreen<T = unknown>(command: OffscreenCommand): Promise<T> {
  return chrome.runtime.sendMessage(command) as Promise<T>;
}

// ── speaker names ────────────────────────────────────────────────────────────

/** Who talked when in the recording, from the call page's reader (src/content/speakers.ts). */
interface SpeakerState {
  tab: number | null;
  timeline: SpeakerChange[];
  participants: string[];
  self: string | null;
  /** Meet: the signed-in Google account's name. Names the recorder's own lines, never leaves a participant out. */
  account?: string | null;
  /** Which source on the page named the recorder (`self`): for the developer log. */
  selfVia?: string | null;
  /** The recorder's name in the workspace's organization: names their lines when the call page doesn't say who they are. */
  me?: string | null;
  /** The last reading of each frame of the call tab that has shown the call (by frame id). */
  frames?: Record<string, FrameReading>;
  /** The call tab was in the background at the last reading. */
  hidden?: boolean;
}
interface FrameReading {
  speaking: string[];
  participants: string[];
  self: string | null;
  account?: string | null;
}
const NO_SPEAKERS: SpeakerState = { tab: null, timeline: [], participants: [], self: null, me: null };
/** Changes kept: lines are named within minutes of being spoken, even when transcription lags. */
const TIMELINE_LIMIT = 5_000;
let speakerState: SpeakerState | null = null;

async function speakers(): Promise<SpeakerState> {
  speakerState ??= (await read<SpeakerState>("session", KEYS.speakers)) ?? { ...NO_SPEAKERS };
  return speakerState;
}

async function saveSpeakers(next: SpeakerState): Promise<void> {
  speakerState = next;
  await write("session", KEYS.speakers, next);
}

/**
 * The name the recorder goes by in the workspace's organization (the name
 * they set on the Sylence page, shared by every app in the org), or null.
 */
async function recorderName(workspace: Workspace): Promise<string | null> {
  try {
    const a = await auth();
    if (!a) return null;
    let org = workspace.org;
    if (!org) {
      const { apps } = await onNode((client) => client.apps.list({}));
      org = (apps as { appId: string; org?: string }[]).find((x) => x.appId === workspace.appId)?.org;
    }
    if (!org) return null;
    const o = (await onNode((client) => client.orgs.get({ org: org! }))) as { memberMetadata?: Record<string, { name?: unknown } | null> };
    const name = o.memberMetadata?.[a.accountId]?.name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch (e) {
    await log(`speakers: no name for the recorder: ${describe(e)}`);
    return null;
  }
}

/** Starts the reader in the recorded tab. Without it (another site, a refused injection) lines stay You / Others. */
async function startSpeakerReader(tabId: number, me: string | null): Promise<void> {
  // The Google account seen in this tab before (the "Ready to join?" screen
  // shows it, the call doesn't) still names the recorder when recording again.
  const before = await speakers();
  const account = before.tab === tabId ? (before.account ?? null) : null;
  await saveSpeakers({ ...NO_SPEAKERS, tab: tabId, me, account });
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["speakers.js"] });
    await log("speakers: reader started");
  } catch (e) {
    await log(`speakers: reader not started: ${describe(e)}`);
  }
}

/**
 * Posts the recording notice in the call's own chat, so everyone in the call
 * knows. Never holds up the recording: a page whose chat can't be found is
 * logged and left alone.
 */
async function announceRecording(
  tabId: number,
  platform: Platform,
  page: { origin: string; version: string | null } | undefined,
  meeting: { appId: string; meetingId: string },
): Promise<void> {
  // Only the public page goes in the chat, never a development address.
  const link = page && new URL(page.origin).hostname.endsWith(`.${APPS_DOMAIN}`) ? workspaceLink(page) : null;
  try {
    // Developer mode: a note that isn't posted comes back with what the page showed (labels, never chat text).
    const diagnose = await developerMode();
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: postCallNotice,
      args: [platform, callNoticeText(link), 8_000, diagnose],
    });
    const report = result?.result as NoticeReport | undefined;
    const outcome = report?.result ?? "no answer";
    await log(`notice: ${outcome}${diagnose && report?.probe ? ` (${report.probe.slice(0, 1_000)})` : ""}`);
    // The meeting says so on the page, for everyone in the workspace.
    if (outcome === "posted") await onNode((_c, app) => app.markNotified({ meetingId: meeting.meetingId }), meeting.appId);
  } catch (e) {
    await log(`notice: not posted: ${describe(e)}`);
  }
}

async function stopSpeakerReader(): Promise<void> {
  const st = await speakers();
  if (st.tab === null) return;
  try {
    await chrome.tabs.sendMessage(st.tab, { target: "speakers", type: "stop" });
  } catch {
    // The tab closed or the reader never started: nothing to stop.
  }
}

async function onSpeakers(e: SpeakersEvent, tabId: number | undefined, frameId = 0): Promise<void> {
  const st = await speakers();
  if (st.tab === null || tabId !== st.tab) return;
  // The reader runs in every frame of the call tab. A frame that has never
  // shown a participant (Meet's helper frames, a shared screen's preview) has
  // nothing to say: its empty readings must not cut off who is talking.
  const key = String(frameId);
  const known = st.frames?.[key];
  if (!known && !e.participants.length && !e.speaking.length && !e.self && !e.account) return;
  const frames = { ...st.frames, [key]: { speaking: e.speaking, participants: e.participants, self: e.self, account: e.account ?? null } };
  const readings = Object.values(frames);
  const names = [...new Set(readings.flatMap((f) => f.speaking))].sort();
  const seen = [...new Set(readings.flatMap((f) => f.participants))];
  const self = readings.find((f) => f.self)?.self ?? st.self;
  const selfVia = e.self ? (e.selfVia ?? null) : (st.selfVia ?? null);
  const account = readings.find((f) => f.account)?.account ?? st.account ?? null;
  if ((self !== st.self || account !== (st.account ?? null)) && (await developerMode())) {
    await log(`speakers: recorder ${self ? `"${self}" from ${selfVia ?? "?"}` : "not on the page"}; Google account ${account ? `"${account}"` : "not seen"}`);
  }
  const participants = seen.length ? seen : st.participants;
  const hidden = !!e.hidden;
  const timeline = pushChange(st.timeline, { at: e.at, names }, TIMELINE_LIMIT);
  if (hidden !== !!st.hidden) {
    await log(hidden ? "speakers: the call tab went to the background (presenting?)" : "speakers: the call tab is shown again");
  }
  await saveSpeakers({ ...st, timeline, self, selfVia, account, participants, frames, hidden });
  const via = e.via;
  await setStatus((s) =>
    s.phase === "recording" || s.phase === "loading-model"
      ? {
          ...s,
          speakers: { via: via ?? s.speakers?.via ?? null, participants: participants.length, self: self ?? account },
        }
      : s,
  );
}

/** Developer mode is on (Settings), so the log may carry the reader's findings: names, never what is said. */
async function developerMode(): Promise<boolean> {
  const s = await settings();
  return s.developer ?? !!s.pageOverride;
}

/** Meet: no source on the call page named the recorder; logs what the reader saw, in developer mode. */
async function onSelfProbe(e: SelfProbeEvent, tabId: number | undefined): Promise<void> {
  const st = await speakers();
  if (st.tab === null || tabId !== st.tab || !(await developerMode())) return;
  await log(`speakers: no name for the recorder on the page (${st.me ? "profile name used" : "lines say You"}): ${String(e.probe).slice(0, 2_000)}`);
}

/**
 * The name for a line: the recorder's own name for the microphone (as the
 * call shows it, else the Google account's, else their profile name), whoever
 * the page showed talking for the call.
 */
async function lineName(speaker: "you" | "others", startedAt: number | undefined, startMs: number, endMs: number): Promise<string> {
  if (!(await settings()).speakerNames) return "";
  const st = await speakers();
  if (speaker === "you") return st.self ?? st.account ?? st.me ?? "";
  if (startedAt === undefined) return "";
  return nameFor(st.timeline, startedAt + startMs, startedAt + endMs, { exclude: [st.self, st.me ?? null], participants: st.participants });
}

// ── sign-in ──────────────────────────────────────────────────────────────────

/**
 * A workspace being created in the sign-in window: the page it opened may
 * borrow the extension's session for it, once, so the person signs in only
 * once. Chrome says which page asks (`sender.origin`); the one-time `state`
 * of this window must match too.
 */
let lending: { origin: string; state: string } | null = null;

chrome.runtime.onMessageExternal?.addListener((message: unknown, sender, respond) => {
  const m = message as { type?: string; state?: string } | null;
  if (m?.type !== "lendSession") return false;
  const asked = lending;
  const origin = sender.origin ?? (sender.url ? new URL(sender.url).origin : "");
  if (!asked || origin !== asked.origin || m.state !== asked.state) {
    respond({ ok: false });
    return false;
  }
  lending = null;
  void auth().then((a) => respond(a ? { ok: true, session: a.session } : { ok: false }));
  return true;
});

/** The sign-in under way, if any (one window at a time). */
let signingIn: Promise<AuthState> | null = null;

/**
 * Sign in, or, while a sign-in window is already open, bring that window to the
 * front and wait for it: pressing Sign in or Create an account twice never opens
 * a second window. (Each sign-in seals its session to its own key, so a second
 * one could not use the first window's answer anyway.)
 */
async function signIn(intent?: SignInIntent, workspace?: NewWorkspace, account?: NewAccount): Promise<AuthState> {
  if (signingIn) {
    if (await focusAuthWindow()) return signingIn;
    signingIn = null;
  }
  const run = openSignIn(intent, workspace, account);
  signingIn = run;
  try {
    return await run;
  } finally {
    if (signingIn === run) signingIn = null;
    // A lend the page never asked for ends with its window.
    lending = null;
  }
}

async function openSignIn(intent?: SignInIntent, workspace?: NewWorkspace, account?: NewAccount): Promise<AuthState> {
  const s = await settings();
  const page = await servedPage(s.pageOverride);
  const request = await newHandoff();
  // Starting a workspace: the ones there now, so the new one can be told apart after.
  const makesWorkspace = intent === "create" || (intent === "signup" && !!account?.ws.trim());
  const before = makesWorkspace ? new Set((await listWorkspaces().catch(() => [])).map((w) => w.appId)) : null;
  // The browser window the popup was opened over: it is focused again, and the popup reopened on it, after.
  const home = await Promise.resolve()
    .then(() => chrome.windows.getLastFocused())
    .catch(() => undefined);
  // The page sends the session only to the extension id it is given here, if it knows it.
  const url = `${signInUrl(page.origin, page.version, request, intent, workspace, account)}&ext=${chrome.runtime.id}`;
  // Signed in already: the page may borrow this session for the create.
  lending = intent === "create" && workspace?.name.trim() && (await auth()) ? { origin: page.origin, state: request.state } : null;
  const answer = await openAuthWindow(
    url,
    `https://${chrome.runtime.id}.chromiumapp.org/`,
    undefined,
    // Signed in already, the page only asks to confirm: a small window. Signing up shows a form first.
    lending ? CREATE_SIGNED_IN_WINDOW : makesWorkspace ? CREATE_WINDOW : undefined,
  );
  if (!answer) throw new Error("Sign-in was cancelled.");
  const session = await openHandoff(request, answer);
  const previous = await auth();
  const next: AuthState = {
    accountId: session.accountId,
    session: {
      accountId: session.accountId,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      refreshToken: session.refreshToken,
    },
    nodeUrl: session.nodeUrl,
    nodes: session.nodes,
    page,
    // The same account on the same page keeps its workspace.
    workspace: previous && previous.accountId === session.accountId ? previous.workspace : null,
  };
  await saveAuth(next);
  await write("session", KEYS.signedOutReason, null);
  let done = next;
  if (before) {
    // The window created a workspace: choose it, so the popup opens on it.
    const made = (await listWorkspaces().catch(() => [])).find((w) => !before.has(w.appId));
    if (made) {
      done = { ...next, workspace: made };
      await saveAuth(done);
    }
  }
  reopenPopup(home?.id);
  return done;
}

/**
 * The popup closed when the sign-in window took focus; open it again so the
 * person carries on where they were. Chrome allows this from Chrome 127; where
 * it does not, the toolbar icon is one click away.
 */
function reopenPopup(windowId?: number): void {
  void (async () => {
    // Back to the window the person was in, then the popup over it once that window has focus.
    try {
      if (windowId !== undefined) await chrome.windows.update(windowId, { focused: true });
      await new Promise((r) => setTimeout(r, 150));
      await chrome.action?.openPopup?.(windowId !== undefined ? { windowId } : undefined);
    } catch {
      // An older browser, or no window to show it on: the toolbar icon is one click away.
    }
  })();
}

/**
 * Is the signed-in account still there? Opening the popup asks: the node
 * refuses a session whose account is gone (a wiped cluster, a removed
 * account, a revoked session), and `onNode` signs out on that. A workspace
 * the account no longer reaches is unchosen, so the popup offers the list.
 * A node that does not answer changes nothing: offline is not signed out.
 */
/**
 * The signed-in page at the release its host serves now. The release saved at
 * sign-in goes stale as soon as a new one is deployed, and every link built
 * from it would open the old page: look it up again, and keep what it says.
 */
async function currentPage(): Promise<{ origin: string; version: string | null } | null> {
  const a = await auth();
  if (!a) return null;
  if (isLocalPage(a.page.origin)) return a.page;
  try {
    const version = await latestVersion(a.page.origin);
    if (version !== a.page.version) {
      await log(`page: ${a.page.version ?? "root"} -> ${version}`);
      const now = await auth();
      if (now) await saveAuth({ ...now, page: { ...now.page, version } });
    }
    return { ...a.page, version };
  } catch {
    return a.page;
  }
}

async function checkSession(): Promise<{ signedIn: boolean }> {
  const a = await auth();
  if (!a) return { signedIn: false };
  void currentPage();
  void resumeSaving(true).catch((e: unknown) => log(`save: ${describe(e)}`));
  const current = await status();
  if (current.phase !== "idle" && current.phase !== "saved" && current.phase !== "error") return { signedIn: true };
  try {
    await forgetGone(await listWorkspaces(), "checkSession");
    return { signedIn: true };
  } catch (e) {
    if (isSignedOut(e)) {
      await log("checkSession: signed out by the node");
      return { signedIn: false };
    }
    return { signedIn: true };
  }
}

/**
 * Unchooses the chosen workspace when `list` no longer has it: deleted (on the
 * web app, where the popup's "Delete" sends the person), or the account was
 * taken out of it. The popup then offers the list.
 */
async function forgetGone(list: Workspace[], why: string): Promise<void> {
  const chosen = (await auth())?.workspace;
  if (!chosen || list.some((w) => w.appId === chosen.appId)) return;
  const now = await auth();
  if (now) await saveAuth({ ...now, workspace: null });
  await log(`${why}: workspace ${chosen.appId} is gone`);
}

async function listWorkspaces(): Promise<Workspace[]> {
  // Every workspace only on a page on this machine; Cloud lists Sylence's.
  const dev = isLocalPage((await settings()).pageOverride);
  const { apps } = await onNode((client) => client.apps.list(dev ? {} : { package: PACKAGE }));
  return pickWorkspaces(apps as AppRow[], PACKAGE, dev);
}

// ── recording ────────────────────────────────────────────────────────────────

async function start(tabId: number): Promise<void> {
  const current = await status();
  if (current.phase === "recording" || current.phase === "starting" || current.phase === "loading-model")
    throw new Error("Already recording.");
  const a = await auth();
  if (!a) throw new Error("Sign in first.");
  if (!a.workspace) throw new Error("Choose a workspace first.");
  const workspace = a.workspace;
  const tab = await chrome.tabs.get(tabId);
  const s = await settings();
  const platform = detectPlatform(tab.url);
  const title = meetingTitle(tab.title, platform);

  await setStatus(() => ({ ...IDLE, phase: "starting" }));
  await write("session", KEYS.transcript, [] as Line[]);
  /** The meeting made for this recording, deleted again if capture never starts. */
  let meetingId: string | null = null;
  try {
    await ensureOffscreen();
    const caps = await toOffscreen<Capabilities>({ target: "offscreen", type: "caps" });
    await rememberCaps(caps);
    // Cloud AI transcribes live: no speech model is needed, loaded or downloaded.
    // The engine chosen here runs the whole call: its notes too, and no second pass with Cloud AI.
    const withCloud = usesCloudAi(s);
    const tier = withCloud ? null : resolveTier(s.tier, caps, s.language);
    // Never record into a model that is not on the laptop: downloading it mid-call
    // is what overwhelms a small machine, and the call would go untranscribed.
    if (tier && !(caps.cached ?? []).includes(tier)) {
      throw new Error(`Download the speech model first (${TIERS[tier].name}): open the model chip below.`);
    }
    await log(
      `start: platform=${platform} engine=${withCloud ? "cloud" : "local"} tier=${tier ?? "none"} choice=${s.tier} lang=${s.language || "auto"} mic=${s.mic} webgpu=${caps.webgpu} mem=${caps.deviceMemoryGb} cores=${caps.cores} cached=${(caps.cached ?? []).join(",") || "none"}`,
    );
    const id = await onNode((_c, app) =>
      app.startMeeting({
        title,
        platform,
        url: meetingUrl(tab.url),
        model: tier ? TIERS[tier].modelId : CLOUD_SPEECH_MODEL,
        language: s.language,
      }),
    );
    meetingId = id;
    queue = await UploadQueue.start(workspace.appId, id, queueStore(id), send);
    await cloud?.clear();
    cloud = withCloud
      ? await CloudQueue.start({ appId: workspace.appId, meetingId: id, startedAt: 0, language: s.language }, cloudStore, cloudNode)
      : null;
    recordingTab = tabId;
    recordingUrl = tab.url ?? null;
    // Kept for a restarted worker: Chrome stops an idle one during a long call.
    await chrome.storage.session.set({ "sylence:tab": tabId, "sylence:tab-url": recordingUrl });
    await setStatus((st) => ({
      ...st,
      phase: withCloud ? "recording" : "loading-model",
      tier,
      engine: withCloud ? "cloud" : "local",
      cloudStopped: null,
      cloudLost: 0,
      meeting: { id, appId: workspace.appId, title, platform, startedAt: Date.now() },
    }));
    // A tab's stream id lives only a few seconds and is used once: ask for it
    // last, right before the offscreen page opens it.
    let streamId: string;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch (e) {
      await log(`tab capture refused: ${describe(e)}`);
      throw e;
    }
    await log("tab stream id taken, capturing");
    const captured = await toOffscreen<boolean>({ target: "offscreen", type: "capture", streamId, meetingId: id, mic: s.mic, tier, language: s.language, engine: withCloud ? "cloud" : "local" });
    // The page could not record the tab: its `captureError` undoes the start (`abandon`).
    // No speaker reader in the call tab then, and no recording notice in the call's chat.
    if (captured === false) {
      await log("start: the offscreen page could not record the tab");
      return;
    }
    const me = s.speakerNames ? await recorderName(workspace) : null;
    if (s.speakerNames && platform !== "other") await startSpeakerReader(tabId, me);
    else await saveSpeakers({ ...NO_SPEAKERS, me });
    // On every start while the setting is on, whether or not developer mode is.
    if (s.announceRecording && platform !== "other") void currentPage().then((page) => announceRecording(tabId, platform, page ?? a.page, { appId: workspace.appId, meetingId: id }));
  } catch (e) {
    await log(`start failed: ${describe(e)}`);
    // No audio can come: drop the empty meeting rather than leave it behind.
    if (meetingId) {
      const id = meetingId;
      await onNode((_c, app) => app.deleteMeeting({ meetingId: id }), workspace.appId).catch(() => undefined);
    }
    await queue?.clear();
    queue = null;
    await cloud?.clear();
    cloud = null;
    recordingTab = null;
    await closeOffscreen().catch(() => undefined);
    await setStatus((st) => ({ ...st, phase: "error", error: describe(e), meeting: null }));
    throw e;
  }
}

let recordingTab: number | null = null;
/** The recorded tab's address when recording started, to tell when it leaves the call. */
let recordingUrl: string | null = null;

/** The notification that asks whether to stop once the call looks over. */
export const CALL_ENDED_NOTIFICATION = "sylence-call-ended";

/**
 * The call looks over (its ended screen, or the tab left it): ask, once,
 * whether to stop. A notification with Stop and Keep recording, the toolbar
 * badge, and the popup's own question. Never stops by itself: a person may
 * rejoin, or record past the call on purpose.
 */
async function onCallEnded(how: string): Promise<void> {
  const s = await status();
  if ((s.phase !== "recording" && s.phase !== "loading-model") || s.callEnded) return;
  await log(`call ended? ${how}`);
  await setStatus((st) => ({ ...st, callEnded: true }));
  try {
    await chrome.action?.setBadgeText?.({ text: "END" });
    await chrome.action?.setBadgeBackgroundColor?.({ color: "#d93025" });
  } catch {
    // No badge: the notification and the popup still ask.
  }
  try {
    await chrome.notifications?.create(CALL_ENDED_NOTIFICATION, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
      title: "The call seems to have ended",
      message: `Sylence is still recording${s.meeting ? ` “${s.meeting.title}”` : ""}. Stop and save the recording?`,
      buttons: [{ title: "Stop and save" }, { title: "Keep recording" }],
      requireInteraction: true,
      priority: 2,
    });
  } catch (e) {
    await log(`call ended: no notification (${describe(e)})`);
  }
}

/** The question answered, or the recording over: no badge, no notification. */
async function clearCallEnded(): Promise<void> {
  await chrome.action?.setBadgeText?.({ text: "" })?.catch?.(() => undefined);
  await chrome.notifications?.clear?.(CALL_ENDED_NOTIFICATION)?.catch?.(() => undefined);
}

/** Keep recording: the question goes away until the call shows its ended screen again. */
async function keepRecording(): Promise<void> {
  await setStatus((st) => ({ ...st, callEnded: false }));
  await clearCallEnded();
  await log("call ended? kept recording");
}
let stopping: Promise<void> | null = null;
/** What the laptop can do, as the offscreen page measured it at the last start. */
let lastCaps: Capabilities | null = null;
async function rememberCaps(caps: Capabilities): Promise<void> {
  lastCaps = caps;
  await write("session", KEYS.caps, caps);
}
/** The last measure, kept in the session too: Chrome may stop the worker during a long call. */
async function knownCaps(): Promise<Capabilities | null> {
  lastCaps ??= await read<Capabilities>("session", KEYS.caps);
  return lastCaps;
}
/** The notes the offscreen page is writing (`notes` / `notesError` settle it). */
let notesWait: { resolve: (n: Notes) => void; reject: (e: Error) => void } | null = null;
/** The transcript the offscreen page is redoing (`improved` / `improveError` settle it). */
let improveWait: { resolve: (e: Extract<OffscreenEvent, { type: "improved" }>) => void; reject: (e: Error) => void } | null = null;
/** Longest the second pass may take: the call's length, and at least this. */
export const IMPROVE_MIN_TIMEOUT_MS = 20 * 60_000;
/** Longest a meeting's notes may take before phrase matching stands in. */
export const NOTES_TIMEOUT_MS = 10 * 60_000;

async function stop(): Promise<void> {
  const s = await status();
  if (s.phase !== "recording" && s.phase !== "loading-model") return;
  await setStatus((st) => ({ ...st, phase: "stopping", callEnded: false }));
  await clearCallEnded();
  await log(`stop pressed (phase was ${s.phase})`);
  // The offscreen page transcribes what it still holds, then answers `drained`.
  await toOffscreen({ target: "offscreen", type: "stop" }).catch(async (e: unknown) => {
    await log(`stop: offscreen page did not answer: ${describe(e)}`);
    await finish(0);
  });
}

/**
 * The tab could not be recorded: nothing was captured, so the meeting just made
 * is deleted (not left empty in the list) and the popup shows why.
 */
async function abandon(message: string): Promise<void> {
  const s = await status();
  const meeting = s.meeting;
  if (meeting) await onNode((_c, app) => app.deleteMeeting({ meetingId: meeting.id }), meeting.appId).catch(() => undefined);
  const q = await currentQueue();
  if (q) await q.clear();
  queue = null;
  await (await currentCloud())?.clear();
  cloud = null;
  recordingTab = null;
  await stopSpeakerReader();
  await closeOffscreen().catch(() => undefined);
  await setStatus((st) => ({ ...st, phase: "error", error: message, meeting: null, link: null }));
}

/**
 * The action items said in the meeting (`lib/actionItems.ts`), added to it:
 * read back the saved transcript, skip what is already there, add the rest.
 */
async function savedTranscript(meeting: { id: string; appId: string }): Promise<SegmentView[]> {
  const lines: SegmentView[] = [];
  let from: number | null = 0;
  while (from !== null) {
    const fromSeq: number = from;
    const page = await onNode((_c, app) => app.transcript({ meetingId: meeting.id, fromSeq, limit: 500 }), meeting.appId);
    lines.push(...page.segments);
    from = page.next;
  }
  return lines;
}

async function addFoundActions(meeting: { id: string; appId: string }, read?: TranscriptLine[]): Promise<number> {
  const lines = read ?? (await savedTranscript(meeting));
  const existing = await onNode((_c, app) => app.listActions({ meetingId: meeting.id }), meeting.appId);
  const found = findActions(
    lines,
    existing.map((x) => x.text),
  );
  for (const f of found) {
    await onNode(
      (_c, app) =>
        app.addAction({ meetingId: meeting.id, text: f.text.slice(0, 500), assignee: f.assignee.slice(0, 100), sourceSeq: f.sourceSeq }),
      meeting.appId,
    );
  }
  return found.length;
}

/**
 * The notes model (lib/notes.ts, run by the offscreen page) reads the saved
 * transcript and writes the summary and action items, which are added to the
 * meeting: the summary only when the meeting has none, each task once. If the
 * model finds no task, phrase matching still looks. Throws when the model
 * could not run, and the caller falls back to phrase matching.
 */
async function writeMeetingNotes(
  meeting: { id: string; appId: string },
  model: NotesModelId,
  phrases = true,
): Promise<{ actions: number; wroteSummary: boolean; byModel: boolean }> {
  const lines = await savedTranscript(meeting);
  if (lines.length === 0) return { actions: 0, wroteSummary: false, byModel: true };
  await setStatus((st) => ({ ...st, phase: "notes", notes: { model, fraction: 0, step: "download" } }));
  const result = new Promise<Notes>((resolve, reject) => {
    notesWait = { resolve, reject };
  });
  const timer = setTimeout(() => notesWait?.reject(new Error("the notes took too long")), NOTES_TIMEOUT_MS);
  let notes: Notes;
  try {
    await toOffscreen({ target: "offscreen", type: "notes", model, lines: lines.map((l) => ({ seq: l.seq, speaker: l.speaker, name: l.name, text: l.text })) });
    notes = await result;
  } finally {
    clearTimeout(timer);
    notesWait = null;
  }
  await log(`notes: ${notes.actions.length} tasks, summary ${notes.summary.length} chars`);
  const existing = await onNode((_c, app) => app.listActions({ meetingId: meeting.id }), meeting.appId);
  const add = actionsToAdd(notes.actions, existing.map((x) => x.text));
  for (const a of add) {
    await onNode((_c, app) => app.addAction({ meetingId: meeting.id, text: a.text, assignee: a.assignee, sourceSeq: null }), meeting.appId);
  }
  const actions = add.length > 0 || !phrases ? add.length : await addFoundActions(meeting, lines);
  let wroteSummary = false;
  // A title is not a summary: the small model sometimes writes only one.
  if (notes.summary.split(/\s+/).length >= 8) {
    const current = await onNode((_c, app) => app.getMeeting({ meetingId: meeting.id }), meeting.appId);
    if (!current.summary.trim()) {
      await onNode((_c, app) => app.setSummary({ meetingId: meeting.id, summary: notes.summary }), meeting.appId);
      wroteSummary = true;
    }
  }
  return { actions, wroteSummary, byModel: add.length > 0 || wroteSummary };
}

/** Drops segments `fromSeq`..`beforeSeq`, batch by batch. */
async function dropSegments(meeting: { id: string; appId: string }, fromSeq: number, beforeSeq: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const r = await withTries(() => onNode((_c, app) => app.dropSegments({ meetingId: meeting.id, fromSeq, beforeSeq }), meeting.appId));
    if (r.remaining === 0) return;
  }
}

/**
 * The second pass (lib/improve.ts): the offscreen page transcribes the whole
 * recording again with the best model; its lines, named from the speaker
 * timeline, are appended after the live ones, then the live ones are dropped,
 * unless edited on the page meanwhile. If the upload fails halfway, what was
 * sent is dropped and the live transcript stays. Returns why it did not replace the transcript, or null.
 */
async function improveTranscript(meeting: { id: string; appId: string }, language: string, durationMs: number): Promise<string | null> {
  await setStatus((st) => ({ ...st, phase: "improving", improve: { step: "transcribe", fraction: 0 } }));
  const result = new Promise<Extract<OffscreenEvent, { type: "improved" }>>((resolve, reject) => {
    improveWait = { resolve, reject };
  });
  const timer = setTimeout(
    () => improveWait?.reject(new Error("the second pass took too long")),
    Math.max(IMPROVE_MIN_TIMEOUT_MS, durationMs),
  );
  let done: Extract<OffscreenEvent, { type: "improved" }>;
  try {
    await toOffscreen({ target: "offscreen", type: "improve", language });
    done = await result;
  } finally {
    clearTimeout(timer);
    improveWait = null;
  }
  await log(`improve: ${done.lines.length} lines`);
  if (done.lines.length === 0) return "The second pass heard no speech.";
  const current = await onNode((_c, app) => app.getMeeting({ meetingId: meeting.id }), meeting.appId);
  const base = current.nextSeq;
  const segments = [];
  for (const [i, l] of done.lines.entries()) {
    const name = await lineName(l.speaker, done.startedAt, l.startMs, l.endMs);
    segments.push({ seq: base + i, speaker: l.speaker, name, startMs: l.startMs, endMs: l.endMs, text: l.text.slice(0, 4_000) });
  }
  try {
    for (let i = 0; i < segments.length; i += 100) {
      const batch = segments.slice(i, i + 100);
      await withTries(() => onNode((_c, app) => app.appendSegments({ meetingId: meeting.id, segments: batch }), meeting.appId));
    }
  } catch (e) {
    await log(`improve: upload failed (${describe(e)}); keeping the live transcript`);
    await endImprove(meeting, { base, keep: "live" });
    return "The live transcript was kept: the improved one couldn't be saved.";
  }
  return endImprove(meeting, { base, keep: "improved" });
}

const LIVE_EDITED = "The live transcript was kept: it was edited on the page during the second pass.";

/** Drops one of the two transcripts a second pass leaves; the live one stays if it was edited. Returns why it stays, or null. */
async function settleImprove(meeting: { id: string; appId: string }, step: NonNullable<Unsaved["improve"]>): Promise<string | null> {
  const edited = step.keep === "improved" && (await savedTranscript(meeting)).some((l) => l.seq < step.base && l.edited);
  if (step.keep === "improved" && !edited) {
    await dropSegments(meeting, 0, step.base);
    return null;
  }
  await dropSegments(meeting, step.base, 0xffffffff);
  return edited ? LIVE_EDITED : null;
}

/** Settles a second pass now, or, when the node does not answer, keeps it to settle on a later try. */
async function endImprove(meeting: { id: string; appId: string }, step: NonNullable<Unsaved["improve"]>): Promise<string | null> {
  try {
    return await settleImprove(meeting, step);
  } catch (e) {
    if (isPermanent(e)) throw e;
    const accountId = (await auth())?.accountId ?? null;
    const failures = 1;
    const later = { failures, retryAt: Date.now() + backoff(failures, MAX_RETRY_MS), lastError: describe(e), improve: step };
    await changeUnsaved(meeting.id, (u) =>
      u ? { ...u, ...later } : { accountId, appId: meeting.appId, meetingId: meeting.id, title: "", durationMs: 0, end: false, audio: false, lines: 0, ...later },
    );
    await scheduleRetry();
    await log(`improve: ${describe(e)}; settled later`);
    return "The live transcript was kept for now: the improved one is saved, and replacing it will finish once the workspace answers.";
  }
}

/**
 * Sends the meeting's recording (kept by the offscreen page) to the workspace in
 * parts of at most 16 MiB (`audioPart`) and attaches them to the meeting: the page then plays it back with
 * the line being said highlighted, as for an uploaded recording. Throws, keeping the recording, when it did not get there.
 */
async function sendCallAudio(u: Unsaved): Promise<RecorderStatus["audio"]> {
  const meeting = { id: u.meetingId, appId: u.appId };
  const audio = await readCallAudio(meeting.id);
  const why = unkeptCallAudio(audio);
  if (why || !audio) return { kept: false, why: why ?? "No audio was recorded." };
  const bytes = await callAudioBytes(audio.blob);
  const parts = audioParts(bytes);
  // Neither call is safe to repeat as is: each keeps one idempotency key for all its tries (lib/retry.ts).
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    await withKeyedTries((idempotencyKey) =>
      onNode((client) => client.callWithBody(meeting.appId, "audioPart", { meetingId: meeting.id, index }, part, { idempotencyKey }), meeting.appId),
    );
  }
  const ms = Math.max(1, Math.min(audio.durationMs || u.durationMs, 0xffffffff));
  try {
    await withKeyedTries((idempotencyKey) =>
      onNode((_c, app) => app.attachAudio({ meetingId: meeting.id, parts: parts.length, mime: audio.mime, durationMs: ms }, { idempotencyKey }), meeting.appId),
    );
  } catch (e) {
    // An attach from an earlier try (a lost answer, a restarted worker) took the parts, so this one is refused: the meeting has it.
    if (!isPermanent(e) || isInAnotherMeeting(e) || !(await hasRecording(meeting, bytes.byteLength))) throw e;
    await log(`save ${meeting.id}: attach refused (${detail(e)}), but the meeting already has the recording`);
  }
  return { kept: true };
}

/** Whether meeting `meeting` holds a recording of `size` bytes. */
async function hasRecording(meeting: { id: string; appId: string }, size: number): Promise<boolean> {
  const m = await withTries(() => onNode((_c, app) => app.getMeeting({ meetingId: meeting.id }), meeting.appId));
  return !!m.audio && m.audio.size === size;
}

/** The contract's refusal of a recording another meeting already holds. */
function isInAnotherMeeting(e: unknown): e is AppError {
  return e instanceof AppError && e.appCode === "InAnotherMeeting";
}

/** Why a recording another meeting holds stays on this laptop, naming that meeting. */
async function heldElsewhere(appId: string, e: AppError): Promise<string> {
  const holder = typeof e.fields.meetingId === "string" ? e.fields.meetingId : "";
  const title = holder ? await onNode((_c, app) => app.getMeeting({ meetingId: holder }), appId).then((m) => m.title, () => "") : "";
  const which = title ? `“${title}”` : holder ? `another meeting (${holder})` : "another meeting";
  return `This recording is already saved with ${which}, so it wasn't added here. A copy stays on this laptop.`;
}

/**
 * Whether the workspace list, read again, no longer has `appId`: the node's
 * `404` alone may be a replica that has not caught up. A list that can't be read says no.
 */
async function workspaceGone(appId: string): Promise<boolean> {
  try {
    const list = await listWorkspaces();
    await forgetGone(list, "save");
    return !list.some((w) => w.appId === appId);
  } catch {
    return false;
  }
}

// ── saving finished calls ────────────────────────────────────────────────────

let unsavedWrite: Promise<unknown> = Promise.resolve();
/** Changes one finished call's record, one change after the other. */
function changeUnsaved(id: string, change: (u: Unsaved | null) => Unsaved | null): Promise<Unsaved | null> {
  const run = unsavedWrite.then(async () => {
    const all = (await read<Record<string, Unsaved>>("local", KEYS.unsaved)) ?? {};
    const next = change(all[id] ?? null);
    if (next) all[id] = next;
    else delete all[id];
    await write("local", KEYS.unsaved, Object.keys(all).length ? all : null);
    return next;
  });
  unsavedWrite = run.catch(() => undefined);
  return run;
}

/** Shows `change` on the popup's status while it is about meeting `id`. */
function reflect(id: string, change: Partial<RecorderStatus>): Promise<void> {
  return setStatus((st) => (st.meeting?.id === id ? { ...st, ...change } : st));
}

const saving = new Map<string, Promise<Unsaved | null>>();
/** One try at saving what is left of meeting `id`; one at a time per meeting. Returns what is still left. */
function saveMeeting(id: string): Promise<Unsaved | null> {
  let run = saving.get(id);
  if (!run) {
    run = trySave(id).finally(() => saving.delete(id));
    saving.set(id, run);
  }
  return run;
}

/** Sends meeting `id`'s waiting lines; says how many are left, and why. */
async function sendLines(id: string): Promise<{ left: number; error: string | null; notFound: boolean }> {
  const q = queue?.snapshot.meetingId === id ? queue : await UploadQueue.restore(queueStore(id), send);
  if (!q) return { left: 0, error: null, notFound: false };
  await q.drain(3);
  const { dropped, lastError, notFound } = q.snapshot;
  if (dropped) await reflect(id, { uploadError: `${dropped.lines} lines couldn't be saved: ${dropped.why}` });
  if (q.pending === 0) await q.clear();
  return { left: q.pending, error: lastError, notFound: !!notFound && q.pending > 0 };
}

/** Meeting `id` can never be saved (deleted, or not this account's): what is left of it goes. */
async function forget(id: string, why: string): Promise<null> {
  await UploadQueue.restore(queueStore(id), send).then((q) => q?.clear());
  await dropCallAudio(id);
  await changeUnsaved(id, () => null);
  await reflect(id, { error: why, pending: 0 });
  await log(`save ${id}: dropped (${why})`);
  return null;
}

/** The finished calls not saved yet that the signed-in account can save. */
async function savable(): Promise<Unsaved[]> {
  const a = await auth();
  if (!a) return [];
  const all = Object.values((await read<Record<string, Unsaved>>("local", KEYS.unsaved)) ?? {});
  return all.filter((u) => !u.accountId || u.accountId === a.accountId);
}

/** Wakes the worker when the next finished call is due another try; a try under way is checked on too. */
async function scheduleRetry(): Promise<void> {
  const all = await savable();
  if (!all.length) {
    await chrome.alarms?.clear(RETRY_ALARM);
    return;
  }
  const next = Math.min(...all.map((u) => u.retryAt));
  await chrome.alarms?.create(RETRY_ALARM, { when: Math.max(next, Date.now() + MIN_ALARM_MS) });
}

/** Tries every finished call whose retry is due (all of them when `now`), for the signed-in account. */
async function resumeSaving(now = false): Promise<void> {
  await adoptLegacyQueue();
  for (const u of await savable()) {
    if (now || u.retryAt <= Date.now()) await saveMeeting(u.meetingId);
  }
  await scheduleRetry();
}

/** The single queue an older version left: it becomes its meeting's, ended and sent like any other. */
async function adoptLegacyQueue(): Promise<void> {
  const old = await read<QueueState>("local", LEGACY_QUEUE);
  if (!old) return;
  await write("local", KEYS.queue + old.meetingId, old);
  const { appId, meetingId } = old;
  const lines = old.pending.length;
  await changeUnsaved(meetingId, (u) => u ?? { accountId: null, appId, meetingId, title: "", durationMs: 0, end: true, audio: false, lines, failures: 0, retryAt: 0, lastError: null });
  await write("local", LEGACY_QUEUE, null);
}

async function trySave(id: string): Promise<Unsaved | null> {
  let u = await changeUnsaved(id, (x) => x && { ...x, retryAt: 0 });
  if (!u) return null;
  const update = async (change: Partial<Unsaved>) => {
    u = (await changeUnsaved(id, (x) => x && { ...x, ...change })) ?? u;
  };
  let failed: unknown = null;
  /** The node answered `404` on the way: the workspace may be gone, or a replica is behind. */
  let notFound = false;
  try {
    const a = await auth();
    if (!a || (u.accountId && a.accountId !== u.accountId)) throw new Error("Sign in with the account that recorded it.");
    const lines = await sendLines(id);
    await update({ lines: lines.left });
    notFound = lines.notFound;
    if (lines.left) failed = new Error(lines.error ?? "Some lines are still waiting.");
    if (u.end) {
      try {
        const { appId, durationMs } = u;
        await withTries(() => onNode((_c, app) => app.endMeeting({ meetingId: id, durationMs: Math.min(durationMs, 0xffffffff) }), appId));
        await update({ end: false });
      } catch (e) {
        if (isPermanent(e)) return await forget(id, `The meeting couldn't be saved: ${describe(e)}`);
        notFound ||= mayBeGone(e);
        failed ??= e;
      }
    }
    if (u.audio) {
      await reflect(id, { savingAudio: true });
      try {
        const audio = await sendCallAudio(u);
        await dropCallAudio(id);
        await update({ audio: false });
        await reflect(id, { audio });
      } catch (e) {
        if (!isPermanent(e)) throw e;
        await log(`save ${id}: recording refused (${detail(e)})`);
        if (isInAnotherMeeting(e)) {
          // Another meeting holds the same recording: the copy here stays, and the person is told which.
          await update({ audio: false });
          await reflect(id, { audio: { kept: false, why: await heldElsewhere(u.appId, e) } });
        } else {
          await dropCallAudio(id);
          await update({ audio: false });
          await reflect(id, { audio: { kept: false, why: `The recording couldn't be saved: ${describe(e)}` } });
        }
      }
    }
    if (u.improve) {
      try {
        await settleImprove({ id, appId: u.appId }, u.improve);
      } catch (e) {
        if (!isPermanent(e)) throw e;
        await log(`improve: ${describe(e)}; both transcripts kept`);
      }
      await update({ improve: null });
    }
    if (failed) throw failed;
    await changeUnsaved(id, () => null);
    await log(`save ${id}: done`);
    return null;
  } catch (e) {
    // A refusal is final; a 404 only once the workspace list no longer has the workspace.
    if ((notFound || mayBeGone(e)) && (await workspaceGone(u.appId))) {
      return await forget(id, "The meeting couldn't be saved: its workspace isn't available. It may have been deleted, or you may no longer have access.");
    }
    const failures = u.failures + 1;
    await update({ failures, retryAt: Date.now() + backoff(failures, MAX_RETRY_MS), lastError: describe(e) });
    await log(`save ${id}: try ${failures} failed (${detail(e)})`);
    return u;
  } finally {
    await reflect(id, { savingAudio: false });
    await scheduleRetry();
  }
}
/**
 * Keeps what is left of the call to save, by meeting, then tries once: whatever
 * does not get there is tried again later (`resumeSaving`). Returns what is left.
 */
async function saveAfterCall(meeting: { id: string; appId: string; title: string }, accountId: string | null, durationMs: number): Promise<Unsaved | null> {
  const q = queue?.snapshot.meetingId === meeting.id ? queue : null;
  await changeUnsaved(meeting.id, () => ({
    accountId,
    appId: meeting.appId,
    meetingId: meeting.id,
    title: meeting.title,
    durationMs,
    end: true,
    audio: true,
    lines: q?.pending ?? 0,
    failures: 0,
    retryAt: 0,
    lastError: null,
  }));
  await reflect(meeting.id, { uploadError: null, audio: null });
  return saveMeeting(meeting.id);
}

/** Everything transcribed: send the rest, end the meeting, close the offscreen page. */
function finish(durationMs: number): Promise<void> {
  stopping ??= (async () => {
    await stopSpeakerReader();
    const s = await status();
    // Cloud AI's pieces first: the ones still out land (and are named) before the meeting ends.
    const c = await currentCloud();
    let cloudLost = 0;
    if (c) {
      await c.drain();
      cloudLost = c.snapshot.lost;
      await log(`cloud: ${c.snapshot.lines} lines, ${cloudLost} stretches lost`);
      await c.clear();
      cloud = null;
    }
    /**
     * The call was started with Cloud AI (even if this laptop took over part of
     * it): Cloud AI writes its notes, and no second pass runs (Cloud AI already
     * used its best speech model). Otherwise every step runs on this laptop.
     */
    const usedCloud = !!c || s.engine === "cloud";
    const a = await auth();
    const meeting = s.meeting;
    // The lines, the end and the recording first, before the slower second pass and notes.
    const left = meeting ? await saveAfterCall(meeting, a?.accountId ?? null, durationMs) : null;
    queue = null;
    const all = !left;
    let link: string | null = null;
    let actions = 0;
    let wroteSummary = false;
    let notesBy: RecorderStatus["notesBy"] = null;
    let improved: RecorderStatus["improved"] = null;
    const lastCaps = await knownCaps();
    if (a && meeting) {
      link = meetingLink((await currentPage()) ?? a.page, meeting.appId, meeting.id);
      const s = await settings();
      if (all && s.improveAfterCall && !usedCloud) {
        // Never downloads the big model here: it runs only where it is allowed and already on the laptop.
        if (!lastCaps || !canImproveAfterCall(lastCaps)) {
          improved = {
            done: false,
            why: !lastCaps?.webgpu
              ? "This browser doesn't offer WebGPU, which the second pass needs."
              : lastCaps && tierBlock("best", lastCaps)
                ? `The second pass is off on this laptop: ${tierBlock("best", lastCaps)}`
                : "The second pass needs Whisper large-v3 turbo downloaded first (Settings, Speech model).",
          };
        } else {
          try {
            const why = await improveTranscript(meeting, s.language, durationMs);
            improved = why ? { done: false, why } : { done: true };
          } catch (e) {
            await log(`improve: ${describe(e)}`);
            improved = { done: false, why: `The second pass failed: ${describe(e)}` };
          }
          await setStatus((st) => ({ ...st, improve: null }));
        }
      }
      // Two switches, each on its own: Find action items (phrase matching) and
      // the experimental Smart notes (a model writes the summary and action items).
      // The engine the call ran on writes its notes, whatever Settings says now.
      if (all && s.smartNotes && usedCloud) {
        // Cloud AI writes the summary and action items on the node; each answer is saved as it arrives.
        try {
          // It charges the Cloud AI allowance: tried again only when the way to the node failed, with one key, so it runs once.
          const queued = await withKeyedTries(
            (idempotencyKey) => onNode((_c, app) => app.analyzeWithAi({ meetingId: meeting.id, model: CLOUD_AI_MODEL }, { idempotencyKey }), meeting.appId),
            3,
            undefined,
            isTransient,
          );
          notesBy = { kind: "cloud", queued };
          await log(`notes: Cloud AI asked (${queued} requests)`);
        } catch (e) {
          await log(`notes: Cloud AI refused (${describe(e)})${s.autoActions ? "; phrase matching instead" : ""}`);
          notesBy = s.autoActions ? { kind: "phrases", why: `Cloud AI couldn't be asked: ${describe(e)}` } : null;
          if (s.autoActions) {
            actions = await addFoundActions(meeting).catch(async (err: unknown) => {
              await log(`actions: ${describe(err)}`);
              return 0;
            });
          }
        }
      } else if (all && (s.autoActions || s.smartNotes)) {
        // A Cloud AI call never runs a model on this laptop: phrase matching only.
        const wanted = s.smartNotes && !usedCloud && lastCaps ? notesModelFor(s.notesModel, lastCaps) : null;
        // Smart notes run by themselves after every call, so they never start a
        // download nobody asked for: only a model already on the laptop runs here
        // (Settings downloads it, or Cloud AI needs none).
        const onLaptop = !!wanted && (lastCaps?.cachedNotes ?? []).includes(wanted);
        const model = onLaptop ? wanted : null;
        let written = false;
        const why = !s.smartNotes
          ? ""
          : lastCaps && !lastCaps.webgpu
            ? "This browser doesn't offer WebGPU, which Smart notes need."
            : wanted && !onLaptop
              ? CLOUD_AI_READY
                ? "No summary yet: download the Smart notes model in Settings, or choose Cloud AI there (nothing to download)."
                : "No summary yet: download the Smart notes model in Settings."
              : "Smart notes didn't run.";
        notesBy = s.autoActions ? { kind: "phrases", why } : null;
        if (model) {
          try {
            const r = await writeMeetingNotes(meeting, model, s.autoActions);
            actions = r.actions;
            wroteSummary = r.wroteSummary;
            written = true;
            notesBy = r.byModel
              ? { kind: "model", model }
              : s.autoActions
                ? { kind: "phrases", why: "The notes model found no task." }
                : null;
          } catch (e) {
            await log(`notes: ${describe(e)}${s.autoActions ? "; phrase matching instead" : ""}`);
            notesBy = s.autoActions ? { kind: "phrases", why: `The notes model failed: ${describe(e)}` } : null;
          }
        }
        if (!written && s.autoActions) {
          actions = await addFoundActions(meeting).catch(async (e: unknown) => {
            await log(`actions: ${describe(e)}`);
            return 0;
          });
        }
      }
    }
    const audio = (await status()).audio;
    await log(`finish: duration=${durationMs}ms saved=${all} pending=${left?.lines ?? 0} actions=${actions} audio=${audio?.kept ?? "none"}${audio && !audio.kept && audio.why ? ` (${audio.why})` : ""}`);
    recordingTab = null;
    recordingUrl = null;
    await clearCallEnded();
    await closeOffscreen().catch(() => undefined);
    await setStatus((st) => ({
      ...st,
      phase: "saved",
      callEnded: false,
      savingAudio: false,
      link,
      actions,
      wroteSummary,
      notesBy,
      improved,
      improve: null,
      notes: null,
      pending: left?.lines ?? 0,
      cloudLost,
      cloudStopped: null,
      uploadError:
        cloudLost > 0
          ? `Cloud AI couldn't transcribe ${cloudLost === 1 ? "1 stretch" : `${cloudLost} stretches`} of the call, so the transcript has gaps there.`
          : st.uploadError,
    }));
  })().finally(() => {
    stopping = null;
  });
  return stopping;
}

// ── events from the offscreen page ───────────────────────────────────────────

async function onOffscreen(event: OffscreenEvent): Promise<void> {
  if (event.type === "segment") await log(`segment: ${event.speaker} ${event.startMs}-${event.endMs}ms, ${event.text.length} chars`);
  else if (event.type === "piece") await log(`piece: ${event.speaker} ${event.startMs}-${event.endMs}ms, ${event.mime}, ${event.audio.length} chars`);
  else if (event.type === "model" && event.state !== "loading") await log(`model ${event.tier}: ${event.state}${event.error ? ` (${event.error})` : ""}`);
  else if (event.type === "stepDown") await log(`step down: ${event.from} -> ${event.to}`);
  else if (event.type === "notice" || event.type === "captureError" || event.type === "log") await log(`${event.type}: ${event.message}`);
  else if (event.type === "drained") await log(`drained: ${event.durationMs}ms`);
  switch (event.type) {
    case "segment": {
      const q = await currentQueue();
      if (!q) return;
      const name = await lineName(event.speaker, event.startedAt, event.startMs, event.endMs);
      await q.add({ speaker: event.speaker, name, startMs: event.startMs, endMs: event.endMs, text: event.text });
      const line: Line = { speaker: event.speaker, name, text: event.text.trim(), startMs: event.startMs };
      const lines = (await read<Line[]>("session", KEYS.transcript)) ?? [];
      lines.push(line);
      await write("session", KEYS.transcript, lines.slice(-TRANSCRIPT_LIMIT));
      await setStatus((s) => ({ ...s, lines: [...s.lines, line].slice(-6) }));
      await flushQueue();
      return;
    }
    case "piece": {
      const c = await currentCloud();
      if (!c) return;
      const index = await c.add({ speaker: event.speaker, startMs: event.startMs, endMs: event.endMs, mime: event.mime, audio: event.audio, startedAt: event.startedAt });
      if (index < 0) await log(`cloud: a ${event.speaker} stretch at ${event.startMs}ms was not kept`);
      await pumpCloud();
      return;
    }
    case "tick":
      await flushQueue();
      await pumpCloud();
      return;
    case "model":
      await setStatus((s) => ({
        ...s,
        tier: event.tier,
        model: event.state === "loading" ? (event.progress ?? { fraction: 0, file: "" }) : null,
        phase: event.state === "ready" && s.phase === "loading-model" ? "recording" : s.phase,
        error: event.state === "error" ? (event.error ?? "The speech model could not load.") : s.error,
      }));
      return;
    case "stepDown":
      await setStatus((s) => ({
        ...s,
        tier: event.to,
        notice: `Switched to ${TIERS[event.to].name} to keep up with the conversation.`,
      }));
      return;
    case "notice":
      await setStatus((s) => ({ ...s, notice: event.message }));
      return;
    case "captureError":
      await abandon(event.message);
      return;
    case "log":
      return;
    case "notesProgress":
      await setStatus((s) => ({ ...s, notes: { model: event.model, fraction: event.fraction, step: event.step } }));
      return;
    case "notes":
      notesWait?.resolve(event.notes);
      return;
    case "notesError":
      await log(`notes: ${event.error}`);
      notesWait?.reject(new Error(event.error));
      await setStatus((s) => (s.phase === "notes" ? s : { ...s, notes: null }));
      return;
    case "drained":
      await finish(event.durationMs);
      return;
    case "improveProgress":
      await setStatus((s) => (s.phase === "improving" ? { ...s, improve: { step: event.step, fraction: event.fraction } } : s));
      return;
    case "improved":
      improveWait?.resolve(event);
      return;
    case "improveError":
      await log(`improve: ${event.error}`);
      improveWait?.reject(new Error(event.error));
      return;
    case "levels":
      return;
  }
}

// ── wiring ───────────────────────────────────────────────────────────────────

let offscreenEvents: Promise<unknown> = Promise.resolve();

async function handle(req: Request): Promise<unknown> {
  switch (req.type) {
    case "signIn":
      return signIn(req.intent, req.workspace, req.account);
    case "signOut":
      await saveAuth(null);
      return null;
    case "listWorkspaces": {
      const list = await listWorkspaces();
      await forgetGone(list, "listWorkspaces");
      return list;
    }
    case "checkSession":
      return checkSession();
    case "openWebApp": {
      const page = await currentPage();
      if (!page) throw new Error("Sign in first.");
      const url =
        req.action === "delete" && req.appId
          ? deleteWorkspaceLink(page, req.appId)
          : req.action === "credits" && CLOUD_AI_READY
            ? creditsLink(page)
            : workspaceLink(page, req.appId);
      await chrome.tabs.create({ url });
      return null;
    }
    case "chooseWorkspace": {
      const a = await auth();
      if (!a) throw new Error("Sign in first.");
      await saveAuth({ ...a, workspace: req.workspace });
      return null;
    }
    case "start":
      return start(req.tabId);
    case "stop":
      return stop();
    case "keepRecording":
      return keepRecording();
    case "useLaptopSpeech":
      return switchToLaptopSpeech();
    case "dismiss":
      await setStatus(() => IDLE);
      return null;
    case "retrySaving":
      await resumeSaving(true);
      return null;
    case "preload": {
      await ensureOffscreen();
      // A model this device must not run is never downloaded, whoever asks.
      const caps = await toOffscreen<Capabilities>({ target: "offscreen", type: "caps" });
      await rememberCaps(caps);
      const blocked = tierBlock(req.tier, caps);
      if (blocked) throw new Error(`${TIERS[req.tier].name} isn't available on this device. ${blocked}`);
      return toOffscreen({ target: "offscreen", type: "preload", tier: req.tier });
    }
    case "preloadNotes":
      await ensureOffscreen();
      return toOffscreen({ target: "offscreen", type: "preloadNotes", model: req.model });
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  const m = message as Partial<OffscreenEvent> & Partial<OffscreenCommand> & { type?: string };
  if (m.target === "offscreen" || (m.target as string | undefined) === "speakers") return false;
  // The call page's own banner answered the call-ended question.
  const asked = (m as { type?: string }).type;
  if ((m.source as string | undefined) === "speakers" && (asked === "stopAsked" || asked === "keepAsked")) {
    const answer = asked;
    void (async () => {
      const { tab } = await recorded();
      if (tab === undefined || tab !== sender.tab?.id) return;
      await (answer === "stopAsked" ? stop() : keepRecording());
    })().catch((err: unknown) => log(`call ended answer failed: ${describe(err)}`));
    return false;
  }
  if ((m.source as string | undefined) === "speakers" && (m.type as string | undefined) === "ended") {
    void (async () => {
      const tab = recordingTab ?? ((await chrome.storage.session.get("sylence:tab"))["sylence:tab"] as number | undefined);
      if (tab !== undefined && tab === sender.tab?.id) await onCallEnded("the call page shows its ended screen");
    })().catch((err: unknown) => log(`call ended failed: ${describe(err)}`));
    return false;
  }
  if ((m.source as string | undefined) === "speakers" && (m.type as string | undefined) === "selfProbe") {
    const e = message as SelfProbeEvent;
    offscreenEvents = offscreenEvents.then(() => onSelfProbe(e, sender.tab?.id)).catch((err: unknown) => log(`speakers failed: ${describe(err)}`));
    return false;
  }
  if ((m.source as string | undefined) === "speakers") {
    const e = message as SpeakersEvent;
    offscreenEvents = offscreenEvents.then(() => onSpeakers(e, sender.tab?.id, sender.frameId ?? 0)).catch((err: unknown) => log(`speakers failed: ${describe(err)}`));
    return false;
  }
  if (m.source === "offscreen") {
    const e = message as OffscreenEvent;
    // Levels are for the popup. Everything else is handled in the order it was
    // sent: a burst of segments keeps every line, and `drained` comes after the
    // segments before it are queued.
    // The notes come while `drained` is still being handled (it waits for
    // them), so they cannot wait in line behind it.
    if (
      e.type === "notes" ||
      e.type === "notesError" ||
      e.type === "notesProgress" ||
      e.type === "improved" ||
      e.type === "improveError" ||
      e.type === "improveProgress"
    ) {
      void onOffscreen(e).catch((err: unknown) => log(`event ${e.type} failed: ${describe(err)}`));
    } else if (e.type !== "levels") {
      offscreenEvents = offscreenEvents.then(() => onOffscreen(e)).catch((err: unknown) => log(`event ${e.type} failed: ${describe(err)}`));
    }
    return false;
  }
  if (sender.id !== chrome.runtime.id) return false;
  handle(message as Request).then(
    (value) => respond({ ok: true, value } satisfies Reply),
    (e: unknown) => respond({ ok: false, error: describe(e) } satisfies Reply),
  );
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    const tab = recordingTab ?? ((await chrome.storage.session.get("sylence:tab"))["sylence:tab"] as number | undefined);
    if (tab === tabId) await stop();
  })();
});

/** The recorded tab and its call's address: this worker's, else what it kept before Chrome stopped it. */
async function recorded(): Promise<{ tab: number | undefined; url: string | null }> {
  if (recordingTab !== null) return { tab: recordingTab, url: recordingUrl };
  const kept = await chrome.storage.session.get(["sylence:tab", "sylence:tab-url"]);
  return { tab: kept["sylence:tab"] as number | undefined, url: (kept["sylence:tab-url"] as string | undefined) ?? null };
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (!change.url) return;
  const url = change.url;
  void (async () => {
    const { tab, url: before } = await recorded();
    if (tab === tabId && leftCall(before, url)) await onCallEnded("the recorded tab left the call");
  })().catch((err: unknown) => log(`call ended failed: ${describe(err)}`));
});

chrome.notifications?.onButtonClicked?.addListener((id, button) => {
  if (id !== CALL_ENDED_NOTIFICATION) return;
  void (button === 0 ? stop() : keepRecording()).catch((e: unknown) => log(`call ended answer failed: ${describe(e)}`));
});

chrome.notifications?.onButtonClicked?.addListener((id, button) => {
  if (id !== CLOUD_STOPPED_NOTIFICATION || button !== 0) return;
  void switchToLaptopSpeech().catch((e: unknown) => log(`cloud: laptop speech failed: ${describe(e)}`));
});

chrome.notifications?.onClicked?.addListener((id) => {
  if (id !== CALL_ENDED_NOTIFICATION && id !== CLOUD_STOPPED_NOTIFICATION) return;
  // The notification itself: the popup asks the same question with more room.
  void chrome.action?.openPopup?.()?.catch?.(() => undefined);
});

// Before the popup shows a setting this version changes.
void migrateSettings().catch((e: unknown) => log(`settings: ${describe(e)}`));

// A restarted worker sends what was waiting.
chrome.runtime.onStartup.addListener(() => {
  void flushQueue(true);
  void pumpCloud(true).catch((e: unknown) => log(`cloud: ${describe(e)}`));
  void resumeSaving(true).catch((e: unknown) => log(`save: ${describe(e)}`));
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === RETRY_ALARM) void resumeSaving().catch((e: unknown) => log(`save: ${describe(e)}`));
});

globalThis.addEventListener?.("online", () => {
  void flushQueue(true);
  void resumeSaving(true).catch((e: unknown) => log(`save: ${describe(e)}`));
});

// Chrome stops an idle worker: whichever event starts it again carries on with what is due.
void resumeSaving().catch((e: unknown) => log(`save: ${describe(e)}`));
