/**
 * The service worker as a state machine, against a fake `chrome.*` and a fake
 * node: start → capture → segments → stop → drained → saved, and every way a
 * recording can go wrong on the way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { explainCode } from "../lib/cloudAi";
import { CLOUD_AI_READY, DEFAULT_SETTINGS, SETTINGS_VERSION, type AuthState, type OffscreenCommand, type OffscreenEvent, type RecorderStatus, type Reply, type Unsaved } from "../lib/messages";
import type { QueuedSegment, QueueState } from "../lib/queue";
import { AppError, NotFound, UnavailableError } from "@calimero-network/mero-js";

// ── a fake node ──────────────────────────────────────────────────────────────

interface Meeting {
  id: string;
  appId: string;
  title: string;
  platform: string;
  model: string;
  ended: boolean;
  durationMs: number;
  segments: Map<number, QueuedSegment & { edited?: boolean }>;
  summary?: string;
}

interface PieceArgs {
  meetingId: string;
  index: number;
  startMs: number;
  mime: string;
  audio: string;
  language: string;
  speaker?: string | null;
}

interface Piece extends PieceArgs {
  status: "sent" | "done" | "failed";
  reason: string;
  code: string;
  fatal: boolean;
  lines: number;
  actionId: string;
}

const appError = (appCode: string, fields: Record<string, unknown>) => Object.assign(new Error(appCode), { appCode, fields });

class FakeNode {
  meetings = new Map<string, Meeting>();
  deleted: string[] = [];
  appendCalls = 0;
  dropCalls: [number, number][] = [];
  /** Org member metadata: the names people set. */
  names: Record<string, { name: string }> = {};
  /** Calls to fail with "offline" before answering again. */
  offline = 0;
  /** Fail every append (the node is down for the whole recording). */
  down = false;
  signedOut = false;
  actions: Array<{ meetingId: string; text: string; assignee: string; sourceSeq: number }> = [];
  aiAsked: Array<{ meetingId: string; model: string }> = [];
  aiRefused: string | null = null;
  apps: Array<{ appId: string; name: string; package: string }> = [{ appId: "app1", name: "Team", package: "com.calimero.sylence" }];
  /** Recordings uploaded as blobs, and the ones attached to meetings. */
  /** The recording parts sent as call bodies. */
  blobs: Array<{ app: string; method: string; meetingId: string; index: number; size: number }> = [];
  attached: Array<{ meetingId: string; parts: number; mime: string; durationMs: number }> = [];
  /** The idempotency key of every call that reached the node, by method, in order. */
  keys = new Map<string, Array<string | undefined>>();
  /** Answers to lose, by method: the call runs (or is answered from its key), then the answer never arrives. */
  lose = new Map<string, number>();
  /** The node no longer knows the keys it was sent: a repeat runs again. */
  keysExpire = false;
  /** What each idempotency key's call answered: the same key is answered again, not run again. */
  private spent = new Map<string, unknown>();
  /** The parts sent for each meeting's recording and not attached yet: an attach takes them. */
  private parts = new Map<string, Map<number, number>>();
  /** The recording each meeting holds. */
  audio = new Map<string, { size: number; mime: string; durationMs: number }>();
  /** Meetings marked as told: the call's chat got the recording notice. */
  notified: string[] = [];
  /** Cloud AI pieces, by meeting and index, as `transcribing` shows them. */
  pieces = new Map<string, Piece>();
  /** Every `transcribePiece` call that got through, in order. */
  pieceSends: PieceArgs[] = [];
  /** `transcribePiece` refuses with this Cloud AI code. */
  pieceRefusal: { code: string; fatal: boolean } | null = null;
  named: Array<{ seq: number; name: string }> = [];
  /** Methods that fail with this error until taken out (`endMeeting`, `audioPart`, `attachAudio`). */
  broken = new Map<string, () => Error>();
  private n = 0;
  private actionN = 0;

  /** Cloud AI's transcript of piece `index` lands: its lines, one a second from the piece's start. */
  landPiece(meetingId: string, index: number, texts: string[]): void {
    const p = this.pieces.get(`${meetingId}:${index}`)!;
    const m = this.meetings.get(meetingId)!;
    texts.forEach((text, j) => {
      const seq = index * 100 + j;
      m.segments.set(seq, { seq, speaker: (p.speaker ?? "others") as "you" | "others", name: "", text, startMs: p.startMs + j * 1_000, endMs: p.startMs + j * 1_000 + 900 });
    });
    p.status = "done";
    p.lines = texts.length;
  }

  failPiece(meetingId: string, index: number, code: string, fatal = false): void {
    const p = this.pieces.get(`${meetingId}:${index}`)!;
    p.status = "failed";
    p.reason = `the node's own words for ${code}`;
    p.code = code;
    p.fatal = fatal;
  }

  inFlight(meetingId: string): number[] {
    return [...this.pieces.values()].filter((p) => p.meetingId === meetingId && p.status === "sent").map((p) => p.index);
  }

  /**
   * Runs `work` once per idempotency key, as the node does: a key seen before
   * is answered with what it answered. Loses the answer while `lose` says so.
   */
  async once<T>(method: string, key: string | undefined, work: () => Promise<T>): Promise<T> {
    this.keys.set(method, [...(this.keys.get(method) ?? []), key]);
    const r = key !== undefined && !this.keysExpire && this.spent.has(key) ? (this.spent.get(key) as T) : await work();
    if (key !== undefined) this.spent.set(key, r);
    const lost = this.lose.get(method) ?? 0;
    if (lost > 0) {
      this.lose.set(method, lost - 1);
      throw new UnavailableError("TIMEOUT", "the answer was lost");
    }
    return r;
  }

  /** Keeps part `index` of `meetingId`'s recording. */
  keepPart(meetingId: string, index: number, size: number): void {
    const parts = this.parts.get(meetingId) ?? new Map<number, number>();
    parts.set(index, size);
    this.parts.set(meetingId, parts);
  }

  /** Throws while `method` is broken. */
  check(method: string): void {
    const fail = this.broken.get(method);
    if (fail) throw fail();
  }

  private gate(): void {
    if (this.offline > 0) {
      this.offline -= 1;
      throw new Error("offline");
    }
  }

  app(appId: string) {
    return {
      startMeeting: async (a: { title: string; platform: string; model: string }) => {
        this.gate();
        const id = `m${++this.n}`;
        this.meetings.set(id, { id, appId, ...a, ended: false, durationMs: 0, segments: new Map(), summary: "" });
        return id;
      },
      appendSegments: async (a: { meetingId: string; segments: QueuedSegment[] }) => {
        this.appendCalls += 1;
        if (this.down) throw new Error("node unreachable");
        this.gate();
        const m = this.meetings.get(a.meetingId);
        if (!m) throw new Error("no such meeting");
        for (const s of a.segments) if (!m.segments.has(s.seq)) m.segments.set(s.seq, s);
        return { added: a.segments.length, skipped: 0, nextSeq: m.segments.size };
      },
      markNotified: async (a: { meetingId: string }) => {
        this.gate();
        this.notified.push(a.meetingId);
        return {};
      },
      endMeeting: async (a: { meetingId: string; durationMs: number }) => {
        this.gate();
        this.check("endMeeting");
        const m = this.meetings.get(a.meetingId)!;
        m.ended = true;
        m.durationMs = a.durationMs;
        return {};
      },
      transcript: async (a: { meetingId: string; fromSeq: number; limit: number }) => {
        const all = [...(this.meetings.get(a.meetingId)?.segments.values() ?? [])].sort((x, y) => x.seq - y.seq);
        const from = all.filter((x) => x.seq >= a.fromSeq);
        const page = from.slice(0, a.limit);
        return { segments: page, next: from.length > a.limit ? page.at(-1)!.seq + 1 : null };
      },
      getMeeting: async (a: { meetingId: string }) => {
        const m = this.meetings.get(a.meetingId);
        const seqs = [...(m?.segments.keys() ?? [])];
        return { title: m?.title ?? "", summary: m?.summary ?? "", nextSeq: seqs.length ? Math.max(...seqs) + 1 : 0, audio: this.audio.get(a.meetingId) ?? null };
      },
      dropSegments: async (a: { meetingId: string; fromSeq: number; beforeSeq: number }) => {
        this.dropCalls.push([a.fromSeq, a.beforeSeq]);
        this.check("dropSegments");
        const m = this.meetings.get(a.meetingId)!;
        let removed = 0;
        for (const seq of [...m.segments.keys()]) {
          if (seq >= a.fromSeq && seq < a.beforeSeq) {
            m.segments.delete(seq);
            removed++;
          }
        }
        return { removed, remaining: 0 };
      },
      setSummary: async (a: { meetingId: string; summary: string }) => {
        this.meetings.get(a.meetingId)!.summary = a.summary;
        return {};
      },
      listActions: async (a: { meetingId: string }) => this.actions.filter((x) => x.meetingId === a.meetingId),
      analyzeWithAi: async (a: { meetingId: string; model: string }, o: { idempotencyKey?: string } = {}) => {
        this.keys.set("analyzeWithAi", [...(this.keys.get("analyzeWithAi") ?? []), o.idempotencyKey]);
        this.check("analyzeWithAi");
        if (this.aiRefused) throw new Error(this.aiRefused);
        this.aiAsked.push(a);
        return 3;
      },
      addAction: async (a: { meetingId: string; text: string; assignee: string; sourceSeq: number }) => {
        this.actions.push(a);
        return `a${this.actions.length}`;
      },
      attachAudio: async (a: { meetingId: string; parts: number; mime: string; durationMs: number }, o: { idempotencyKey?: string } = {}) => {
        this.check("attachAudio");
        return this.once("attachAudio", o.idempotencyKey, async () => {
          // As the contract: the parts must be there, and attaching takes them.
          const parts = this.parts.get(a.meetingId);
          let size = 0;
          for (let i = 0; i < a.parts; i++) {
            const part = parts?.get(i);
            if (part === undefined) throw new AppError("refused", { code: "NotFound", fields: { message: `part ${i} of the recording was not sent` } });
            size += part;
          }
          this.parts.delete(a.meetingId);
          this.attached.push(a);
          this.audio.set(a.meetingId, { size, mime: a.mime, durationMs: a.durationMs });
          return {};
        });
      },
      transcribePiece: async (a: PieceArgs) => {
        this.gate();
        if (this.pieceRefusal) throw appError("CloudAi", { ...this.pieceRefusal, message: "refused" });
        const key = `${a.meetingId}:${a.index}`;
        const old = this.pieces.get(key);
        if (old && old.status !== "failed") throw appError("PieceTaken", { status: old.status, actionId: old.actionId, message: "taken" });
        this.pieceSends.push(a);
        const actionId = `a.${++this.actionN}`;
        this.pieces.set(key, { ...a, status: "sent", reason: "", code: "", fatal: false, lines: 0, actionId });
        return actionId;
      },
      transcribing: async (a: { meetingId: string; fromIndex: number }) =>
        [...this.pieces.values()]
          .filter((p) => p.meetingId === a.meetingId && p.index >= a.fromIndex)
          .sort((x, y) => x.index - y.index)
          .map((p) => ({ index: p.index, startMs: p.startMs, status: p.status, reason: p.reason, code: p.code, fatal: p.fatal, lines: p.lines, actionId: p.actionId })),
      nameSegments: async (a: { meetingId: string; names: { seq: number; name: string }[] }) => {
        const m = this.meetings.get(a.meetingId)!;
        for (const n of a.names) {
          const seg = m.segments.get(n.seq);
          if (seg) seg.name = n.name;
          this.named.push(n);
        }
        return a.names.length;
      },
      deleteMeeting: async (a: { meetingId: string }) => {
        this.deleted.push(a.meetingId);
        this.meetings.delete(a.meetingId);
        return { remaining: 0 };
      },
    };
  }

  texts(id: string): string[] {
    const m = this.meetings.get(id);
    if (!m) return [];
    return [...m.segments.values()].sort((a, b) => a.seq - b.seq).map((s) => s.text);
  }
}

let node: FakeNode;

class LoginRequired extends Error {}

vi.mock("../lib/session", () => ({
  withClient: async (
    auth: AuthState,
    _save: unknown,
    work: (client: unknown, app: unknown) => Promise<unknown>,
  ) => {
    if (node.signedOut) throw new LoginRequired("session over");
    if (node.offline > 0) {
      node.offline -= 1;
      throw new Error("offline");
    }
    const client = {
      apps: {
        list: async () => ({ apps: node.apps }),
        delete: async (a: { app: string }) => {
          node.apps = node.apps.filter((x) => x.appId !== a.app);
          return { appId: a.app, deleted: true };
        },
      },
      callWithBody: async (app: string, method: string, args: { meetingId: string; index: number }, body: Uint8Array, o: { idempotencyKey?: string } = {}) => {
        node.check(method);
        return node.once(method, o.idempotencyKey, async () => {
          node.blobs.push({ app, method, meetingId: args.meetingId, index: args.index, size: body.byteLength });
          node.keepPart(args.meetingId, args.index, body.byteLength);
          return { result: args.index };
        });
      },
      orgs: { get: async () => ({ memberMetadata: node.names }) },
    };
    return work(client, node.app(auth.workspace?.appId ?? ""));
  },
  isSignedOut: (e: unknown) => e instanceof LoginRequired,
  describe: (e: unknown) => (e instanceof AppError ? String(e.fields.message) : e instanceof Error ? e.message : String(e)),
  detail: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

/** The calls' recordings the offscreen page kept, by meeting, as the audio store holds them. */
const callAudio = new Map<string, { blob: Blob; mime: string; durationMs: number }>();
vi.mock("../lib/callAudio", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readCallAudio: async (meetingId: string) => callAudio.get(meetingId) ?? null,
  dropCallAudio: async (meetingId: string) => void callAudio.delete(meetingId),
}));
const someAudio = (bytes = 4_000) => ({ blob: new Blob([new Uint8Array(bytes)], { type: "audio/webm" }), mime: "audio/webm", durationMs: 60_500 });

// ── a fake chrome ────────────────────────────────────────────────────────────

type Listener = (message: unknown, sender: { id?: string; tab?: { id: number }; frameId?: number }, respond: (r: unknown) => void) => boolean | void;

interface Harness {
  local: Map<string, unknown>;
  session: Map<string, unknown>;
  toOffscreen: OffscreenCommand[];
  /** Answers offscreen commands (caps, capture, stop). */
  offscreen: (c: OffscreenCommand) => Promise<unknown>;
  offscreenOpen: boolean;
  offscreenCreated: number;
  offscreenClosed: number;
  streamIdError: Error | null;
  streamIdsTaken: number;
  removedListeners: ((tabId: number) => void)[];
  updatedListeners: ((tabId: number, change: { url?: string }) => void)[];
  notifications: { id: string; options: { title: string; message: string; buttons?: { title: string }[] } }[];
  cleared: string[];
  badge: string;
  buttonListeners: ((id: string, button: number) => void)[];
  startupListeners: (() => void)[];
  alarmListeners: ((alarm: { name: string }) => void)[];
  /** The worker's `online` listeners: the browser is back online. */
  onlineListeners: (() => void)[];
  /** Alarms set, by name: when each goes off. */
  alarms: Map<string, number>;
  listener: Listener | null;
  /** The tab Record is pressed on. */
  tab: { url: string; title: string };
  /** Tabs the speaker reader was injected into, and messages sent to tabs. */
  injected: number[];
  /** Recording notices posted in a call's chat: the tab and the function's arguments. */
  notices: { tabId: number; args: unknown[] }[];
  /** What the call tab answers for a notice. */
  noticeReport: { result: string; probe?: string };
  /** Tabs opened, by address. */
  created: string[];
  tabMessages: { tabId: number; message: unknown }[];
}

function installChrome(): Harness {
  const h: Harness = {
    local: new Map(),
    session: new Map(),
    toOffscreen: [],
    offscreen: async (c) => {
      if (c.type === "caps") return { webgpu: false, deviceMemoryGb: 8, cores: 8, cached: ["light", "ultralight"] };
      return true;
    },
    offscreenOpen: false,
    offscreenCreated: 0,
    offscreenClosed: 0,
    streamIdError: null,
    streamIdsTaken: 0,
    removedListeners: [],
    updatedListeners: [],
    notifications: [],
    cleared: [],
    badge: "",
    buttonListeners: [],
    startupListeners: [],
    alarmListeners: [],
    onlineListeners: [],
    alarms: new Map(),
    listener: null,
    tab: { url: "https://meet.google.com/abc-defg-hij", title: "Meet - Weekly sync" },
    injected: [],
    notices: [],
    noticeReport: { result: "posted" },
    created: [],
    tabMessages: [],
  };
  const area = (map: Map<string, unknown>) => ({
    get: async (key: string) => (map.has(key) ? { [key]: structuredClone(map.get(key)) } : {}),
    set: async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) map.set(k, structuredClone(v));
    },
    remove: async (key: string) => {
      map.delete(key);
    },
  });
  const chromeLike = {
    storage: { local: area(h.local), session: area(h.session), onChanged: { addListener() {}, removeListener() {} } },
    runtime: {
      id: "ext",
      getURL: (p: string) => `chrome-extension://ext/${p}`,
      ContextType: { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT" },
      getContexts: async () => (h.offscreenOpen ? [{}] : []),
      sendMessage: async (m: OffscreenCommand) => {
        h.toOffscreen.push(m);
        if (!h.offscreenOpen) throw new Error("Could not establish connection. Receiving end does not exist.");
        return h.offscreen(m);
      },
      onMessage: { addListener: (l: Listener) => (h.listener = l) },
      onStartup: { addListener: (l: () => void) => h.startupListeners.push(l) },
    },
    offscreen: {
      Reason: { USER_MEDIA: "USER_MEDIA", AUDIO_PLAYBACK: "AUDIO_PLAYBACK" },
      createDocument: async () => {
        h.offscreenOpen = true;
        h.offscreenCreated += 1;
      },
      closeDocument: async () => {
        h.offscreenOpen = false;
        h.offscreenClosed += 1;
      },
    },
    tabCapture: {
      getMediaStreamId: async () => {
        h.streamIdsTaken += 1;
        if (h.streamIdError) throw h.streamIdError;
        return `stream-${h.streamIdsTaken}`;
      },
    },
    tabs: {
      get: async (id: number) => ({ id, ...h.tab }),
      onRemoved: { addListener: (l: (tabId: number) => void) => h.removedListeners.push(l) },
      onUpdated: { addListener: (l: (tabId: number, change: { url?: string }) => void) => h.updatedListeners.push(l) },
      sendMessage: async (tabId: number, message: unknown) => {
        h.tabMessages.push({ tabId, message });
      },
      create: async ({ url }: { url: string }) => {
        h.created.push(url);
        return { id: 99 };
      },
    },
    notifications: {
      create: async (id: string, options: Harness["notifications"][number]["options"]) => {
        h.notifications.push({ id, options });
        return id;
      },
      clear: async (id: string) => {
        h.cleared.push(id);
        return true;
      },
      onButtonClicked: { addListener: (l: (id: string, button: number) => void) => h.buttonListeners.push(l) },
      onClicked: { addListener() {} },
    },
    alarms: {
      create: async (name: string, info: { when: number }) => void h.alarms.set(name, info.when),
      clear: async (name: string) => h.alarms.delete(name),
      onAlarm: { addListener: (l: (alarm: { name: string }) => void) => h.alarmListeners.push(l) },
    },
    action: {
      setBadgeText: async ({ text }: { text: string }) => {
        h.badge = text;
      },
      setBadgeBackgroundColor: async () => undefined,
    },
    scripting: {
      executeScript: async ({ target, func, args }: { target: { tabId: number }; func?: unknown; args?: unknown[] }) => {
        if (func) {
          h.notices.push({ tabId: target.tabId, args: args ?? [] });
          return [{ result: h.noticeReport }];
        }
        h.injected.push(target.tabId);
        return [];
      },
    },
  };
  (globalThis as unknown as { chrome: unknown }).chrome = chromeLike;
  // Each worker its own: a listener on the real global would outlive the test.
  globalThis.addEventListener = ((type: string, l: () => void) => {
    if (type === "online") h.onlineListeners.push(l);
  }) as typeof globalThis.addEventListener;
  return h;
}

const AUTH: AuthState = {
  accountId: "acc",
  session: { accountId: "acc", sessionToken: "s", expiresAt: 0, refreshToken: "r" },
  nodeUrl: "http://localhost:2501",
  nodes: [],
  page: { origin: "http://localhost:5173", version: null },
  workspace: { appId: "app1", name: "Team" },
};

let h: Harness;

/** Settles every pending promise chain (storage writes are async). */
async function settle(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
}

function request(message: unknown): Promise<Reply> {
  return new Promise((resolve) => {
    const async = h.listener!(message, { id: "ext" }, (r) => resolve(r as Reply));
    if (async !== true) resolve({ ok: true, value: undefined });
  });
}

type Event = OffscreenEvent extends infer E ? (E extends OffscreenEvent ? Omit<E, "source"> : never) : never;

async function event(e: Event): Promise<void> {
  h.listener!({ ...e, source: "offscreen" }, {}, () => undefined);
  await settle();
}

const status = () => h.session.get("sylence:status") as RecorderStatus;

/** Runs time on (the backoffs between retries) until the recording is saved. */
async function untilSaved(): Promise<void> {
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"], shouldAdvanceTime: true, advanceTimeDelta: 1_000 });
  for (let i = 0; i < 400 && status().phase !== "saved"; i++) await vi.advanceTimersByTimeAsync(1_000);
  vi.useRealTimers();
}
const savedQueue = (meetingId = "m1") => h.local.get(`sylence:queue:${meetingId}`) as QueueState | undefined;
const unsaved = () => (h.local.get("sylence:unsaved") as Record<string, Unsaved> | undefined) ?? {};

/** The retry alarm goes off when it was set for; the backoffs inside the try run on fake time. */
async function ringAlarm(): Promise<void> {
  const when = h.alarms.get("sylence-save");
  expect(when).toBeDefined();
  h.alarms.delete("sylence-save");
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"], shouldAdvanceTime: true, advanceTimeDelta: 1_000 });
  vi.setSystemTime(when!);
  for (const l of h.alarmListeners) l({ name: "sylence-save" });
  await vi.advanceTimersByTimeAsync(1_000);
  for (let i = 0; i < 400 && Object.values(unsaved()).some((u) => u.retryAt === 0); i++) await vi.advanceTimersByTimeAsync(1_000);
  vi.useRealTimers();
}
const logLines = () => (h.session.get("sylence:log") as string[] | undefined) ?? [];

async function boot(): Promise<void> {
  vi.resetModules();
  callAudio.clear();
  node = new FakeNode();
  h = installChrome();
  h.local.set("sylence:auth", AUTH);
  // An install that has had this version's settings migrations.
  h.local.set("sylence:settings-version", SETTINGS_VERSION);
  await import("./index");
}

const segment = (speaker: "you" | "others", startMs: number, text: string, startedAt?: number) =>
  ({ type: "segment", speaker, startMs, endMs: startMs + 2_000, text, startedAt }) as const;

/** The call page's reader reporting who is talking, from tab `tab`. */
async function speakers(
  at: number,
  speaking: string[],
  extra: { participants?: string[]; self?: string | null; tab?: number; frame?: number; hidden?: boolean } = {},
): Promise<void> {
  h.listener!(
    {
      source: "speakers",
      type: "speakers",
      at,
      platform: "meet",
      speaking,
      participants: extra.participants ?? [],
      self: extra.self ?? null,
      via: speaking.length ? "meet-tiles" : null,
      hidden: extra.hidden,
    },
    { tab: { id: extra.tab ?? 7 }, frameId: extra.frame ?? 0 },
    () => undefined,
  );
  await settle();
}

beforeEach(async () => {
  vi.useRealTimers();
  await boot();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("service worker: a recording", () => {
  it("starts, records, stops and saves the whole transcript", async () => {
    const r = await request({ type: "start", tabId: 7 });
    expect(r).toEqual({ ok: true, value: undefined });
    const st = status();
    expect(st.phase).toBe("loading-model");
    expect(st.meeting).toMatchObject({ id: "m1", appId: "app1", title: "Weekly sync", platform: "meet" });
    expect(node.meetings.get("m1")).toMatchObject({ title: "Weekly sync", platform: "meet", model: expect.any(String) });
    // The offscreen page was opened, asked what the laptop can do, then told to capture.
    expect(h.offscreenCreated).toBe(1);
    expect(h.toOffscreen.map((c) => c.type)).toEqual(["caps", "capture"]);
    expect(h.toOffscreen[1]).toMatchObject({ streamId: "stream-1", mic: true, language: "en" });

    await event({ type: "model", tier: "light", state: "ready" });
    expect(status().phase).toBe("recording");

    await event(segment("others", 0, "Good morning everyone"));
    await event(segment("you", 2_500, "  Morning, shall we start?  "));
    expect(node.texts("m1")).toEqual(["Good morning everyone", "Morning, shall we start?"]);
    expect(status().lines.map((l) => l.text)).toEqual(["Good morning everyone", "Morning, shall we start?"]);
    expect(h.session.get("sylence:transcript")).toHaveLength(2);

    await request({ type: "stop" });
    expect(status().phase).toBe("stopping");
    expect(h.toOffscreen.at(-1)).toEqual({ target: "offscreen", type: "stop" });

    // What was still being transcribed arrives before `drained`.
    await event(segment("others", 5_000, "Last words"));
    await event({ type: "drained", durationMs: 61_000 });
    const done = status();
    expect(done.phase).toBe("saved");
    expect(done.link).toContain("m1");
    expect(done.pending).toBe(0);
    expect(done.error).toBeNull();
    const m = node.meetings.get("m1")!;
    expect(m.ended).toBe(true);
    expect(m.durationMs).toBe(61_000);
    expect(node.texts("m1")).toEqual(["Good morning everyone", "Morning, shall we start?", "Last words"]);
    expect(savedQueue()).toBeUndefined();
    expect(h.offscreenOpen).toBe(false);
    // The log names steps, never what was said.
    expect(logLines().join("\n")).not.toContain("Good morning");
  });

  it("keeps the last segment when drained arrives right behind it", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    await request({ type: "stop" });
    // Both delivered in the same tick, as the offscreen page sends them.
    h.listener!({ ...segment("others", 0, "final sentence"), source: "offscreen" }, {}, () => undefined);
    h.listener!({ type: "drained", durationMs: 3_000, source: "offscreen" }, {}, () => undefined);
    await settle(60);
    expect(status().phase).toBe("saved");
    expect(node.texts("m1")).toEqual(["final sentence"]);
    expect(savedQueue()).toBeUndefined();
  });

  it("numbers segments in arrival order even when they come in a burst", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    for (let i = 0; i < 12; i++) h.listener!({ ...segment("others", i * 1_000, `line ${i}`), source: "offscreen" }, {}, () => undefined);
    await settle(80);
    const seqs = [...node.meetings.get("m1")!.segments.values()].map((s) => [s.seq, s.text]);
    expect(seqs.sort((a, b) => (a[0] as number) - (b[0] as number))).toEqual(
      Array.from({ length: 12 }, (_, i) => [i, `line ${i}`]),
    );
    expect(status().lines).toHaveLength(6);
    expect(h.session.get("sylence:transcript")).toHaveLength(12);
  });

  it("refuses a second start while recording", async () => {
    await request({ type: "start", tabId: 7 });
    const again = await request({ type: "start", tabId: 8 });
    expect(again).toEqual({ ok: false, error: "Already recording." });
    expect(node.meetings.size).toBe(1);
  });

  it("asks for sign-in and a workspace before recording", async () => {
    h.local.set("sylence:auth", { ...AUTH, workspace: null });
    expect(await request({ type: "start", tabId: 7 })).toEqual({ ok: false, error: "Choose a workspace first." });
    h.local.delete("sylence:auth");
    expect(await request({ type: "start", tabId: 7 })).toEqual({ ok: false, error: "Sign in first." });
    expect(node.meetings.size).toBe(0);
  });

  it("takes the tab's stream id last, after the meeting exists", async () => {
    await request({ type: "start", tabId: 7 });
    expect(h.streamIdsTaken).toBe(1);
    const order = logLines().map((l) => l.slice(13));
    const startAt = order.findIndex((l) => l.startsWith("start:"));
    const takenAt = order.findIndex((l) => l.startsWith("tab stream id taken"));
    expect(startAt).toBeGreaterThanOrEqual(0);
    expect(takenAt).toBeGreaterThan(startAt);
  });
});

describe("service worker: the call's recording", () => {
  const recordAndStop = async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    await event(segment("others", 0, "Good morning everyone"));
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 61_000 });
  };

  it("is saved with the meeting for playback, as an uploaded recording is", async () => {
    callAudio.set("m1", someAudio());
    await recordAndStop();
    expect(node.blobs).toEqual([{ app: "app1", method: "audioPart", meetingId: "m1", index: 0, size: 4_000 }]);
    expect(node.attached).toEqual([{ meetingId: "m1", parts: 1, mime: "audio/webm", durationMs: 60_500 }]);
    expect(status().audio).toEqual({ kept: true });
    expect(status().savingAudio).toBe(false);
    expect(logLines().some((l) => /finish: .*audio=true/.test(l))).toBe(true);
  });

  it("sends a recording over 16 MiB in parts, then attaches them together", async () => {
    const size = 16 * 1024 * 1024 + 5;
    callAudio.set("m1", { ...someAudio(size), durationMs: 5_400_000 });
    await recordAndStop();
    expect(node.blobs.map((b) => [b.index, b.size])).toEqual([
      [0, 16 * 1024 * 1024],
      [1, 5],
    ]);
    expect(node.attached).toEqual([{ meetingId: "m1", parts: 2, mime: "audio/webm", durationMs: 5_400_000 }]);
    expect(status().audio).toEqual({ kept: true });
  });

  it("leaves the meeting without audio, and says why, when there is none or it is too large", async () => {
    await recordAndStop();
    expect(node.attached).toEqual([]);
    expect(status().audio).toEqual({ kept: false, why: "No audio was recorded." });

    await boot();
    const big = someAudio(1);
    Object.defineProperty(big.blob, "size", { value: 60 * 1024 * 1024 });
    callAudio.set("m1", big);
    await recordAndStop();
    expect(node.blobs).toEqual([]);
    expect(status().audio).toMatchObject({ kept: false, why: expect.stringMatching(/longer than one workspace file holds/) });
  });
});

describe("service worker: saving after the call", () => {
  const recordAndStop = async (meetingId = "m1", text = "Good morning everyone") => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    await event(segment("others", 0, text));
    callAudio.set(meetingId, someAudio());
    await request({ type: "stop" });
    h.listener!({ type: "drained", durationMs: 61_000, source: "offscreen" }, {}, () => undefined);
    await untilSaved();
  };
  const unavailable = () => new Error("503 Service Unavailable");

  it("keeps the recording when attaching it fails at Stop, and attaches it on a later try", async () => {
    node.broken.set("attachAudio", unavailable);
    await recordAndStop();
    expect(status().phase).toBe("saved");
    expect(node.attached).toEqual([]);
    expect(callAudio.has("m1")).toBe(true);
    expect(unsaved().m1).toMatchObject({ end: false, audio: true, failures: 1, lastError: "503 Service Unavailable" });
    expect(unsaved().m1!.retryAt).toBeGreaterThan(Date.now());

    // Still down at the first retry: kept, and the next one waits longer.
    const first = unsaved().m1!.retryAt;
    await ringAlarm();
    expect(callAudio.has("m1")).toBe(true);
    expect(unsaved().m1!.failures).toBe(2);
    expect(unsaved().m1!.retryAt - first).toBeGreaterThanOrEqual(1_000);

    node.broken.delete("attachAudio");
    await ringAlarm();
    expect(node.attached).toEqual([{ meetingId: "m1", parts: 1, mime: "audio/webm", durationMs: 60_500 }]);
    expect(callAudio.has("m1")).toBe(false);
    expect(unsaved()).toEqual({});
    expect(status().audio).toEqual({ kept: true });
  });

  it("ends the meeting on a later try when ending it fails at Stop", async () => {
    node.broken.set("endMeeting", unavailable);
    await recordAndStop();
    expect(node.meetings.get("m1")!.ended).toBe(false);
    expect(unsaved().m1).toMatchObject({ end: true, durationMs: 61_000 });
    node.broken.delete("endMeeting");
    await ringAlarm();
    expect(node.meetings.get("m1")).toMatchObject({ ended: true, durationMs: 61_000 });
    expect(unsaved()).toEqual({});
  });

  it("never lets a new call overwrite an older one not saved yet", async () => {
    node.down = true;
    node.broken.set("audioPart", unavailable);
    await recordAndStop("m1", "first call");
    expect(unsaved().m1).toMatchObject({ lines: 1, audio: true });

    // The node is back for the second call, before the first one's retry is due.
    node.down = false;
    node.broken.delete("audioPart");
    await recordAndStop("m2", "second call");
    expect(node.texts("m2")).toEqual(["second call"]);
    expect(node.attached.map((a) => a.meetingId)).toEqual(["m2"]);
    expect(savedQueue("m1")!.pending.map((s) => s.text)).toEqual(["first call"]);
    expect(callAudio.has("m1")).toBe(true);
    expect(Object.keys(unsaved())).toEqual(["m1"]);

    await ringAlarm();
    expect(node.texts("m1")).toEqual(["first call"]);
    expect(node.attached.map((a) => a.meetingId)).toEqual(["m2", "m1"]);
    expect(unsaved()).toEqual({});
  });

  it("tries again as soon as the browser is back online", async () => {
    node.broken.set("attachAudio", unavailable);
    await recordAndStop();
    node.broken.delete("attachAudio");
    for (const l of h.onlineListeners) l();
    await settle(40);
    expect(node.attached).toHaveLength(1);
    expect(unsaved()).toEqual({});
  });

  it("carries on after the service worker restarts", async () => {
    node.broken.set("attachAudio", unavailable);
    await recordAndStop();
    node.broken.delete("attachAudio");
    // A new worker over the same storage, once the retry is due.
    const local = new Map(h.local);
    const due = unsaved().m1!.retryAt;
    vi.resetModules();
    h = installChrome();
    for (const [k, v] of local) h.local.set(k, v);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(due);
    await import("./index");
    vi.useRealTimers();
    await settle(40);
    expect(node.attached).toHaveLength(1);
    expect(unsaved()).toEqual({});
  });

  it("drops what is left when the meeting is gone, and does not try again", async () => {
    node.broken.set("endMeeting", () => new AppError("refused", { code: "NotFound", fields: { message: "no such meeting" } }));
    await recordAndStop();
    expect(unsaved()).toEqual({});
    expect(callAudio.has("m1")).toBe(false);
    expect(h.alarms.has("sylence-save")).toBe(false);
    expect(status().error).toBe("The meeting couldn't be saved: no such meeting");
  });

  it("waits for the account that recorded it, then saves it when the popup opens", async () => {
    node.broken.set("attachAudio", unavailable);
    await recordAndStop();
    node.broken.delete("attachAudio");
    h.local.set("sylence:auth", { ...AUTH, accountId: "someone-else" });
    await ringAlarm();
    expect(node.attached).toEqual([]);
    expect(callAudio.has("m1")).toBe(true);
    // Not woken again for a call this account can't save.
    expect(h.alarms.has("sylence-save")).toBe(false);
    h.local.set("sylence:auth", AUTH);
    await request({ type: "checkSession" });
    await settle(40);
    expect(node.attached).toHaveLength(1);
    expect(unsaved()).toEqual({});
  });

  it("retries now when the person asks", async () => {
    node.broken.set("attachAudio", unavailable);
    await recordAndStop();
    node.broken.delete("attachAudio");
    expect((await request({ type: "retrySaving" })).ok).toBe(true);
    await settle(40);
    expect(node.attached).toHaveLength(1);
    expect(unsaved()).toEqual({});
  });

  it("sends a part and the attach again with the same key when an answer is lost, and counts it saved", async () => {
    node.lose.set("audioPart", 1);
    node.lose.set("attachAudio", 1);
    await recordAndStop();
    const parts = node.keys.get("audioPart")!;
    const attaches = node.keys.get("attachAudio")!;
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBeTruthy();
    expect(parts[1]).toBe(parts[0]);
    expect(attaches).toHaveLength(2);
    expect(attaches[0]).toBeTruthy();
    expect(attaches[1]).toBe(attaches[0]);
    expect(node.attached).toHaveLength(1);
    expect(status().audio).toEqual({ kept: true });
    expect(callAudio.has("m1")).toBe(false);
    expect(unsaved()).toEqual({});
  });

  it("counts the recording saved when a repeated attach is refused because the lost one attached it", async () => {
    // The first attach runs but its answer is lost, and the node no longer knows its key:
    // the repeat runs again, finds the parts taken, and is refused.
    node.lose.set("attachAudio", 1);
    node.keysExpire = true;
    await recordAndStop();
    expect(node.keys.get("attachAudio")).toHaveLength(2);
    expect(node.attached).toHaveLength(1);
    expect(status().audio).toEqual({ kept: true });
    expect(callAudio.has("m1")).toBe(false);
    expect(unsaved()).toEqual({});
  });

  it("still drops a recording the workspace refuses and does not have", async () => {
    node.broken.set("attachAudio", () => new AppError("refused", { code: "Refused", fields: { message: "an account keeps at most 500 recordings" } }));
    await recordAndStop();
    expect(node.attached).toEqual([]);
    expect(callAudio.has("m1")).toBe(false);
    expect(status().audio).toEqual({ kept: false, why: "The recording couldn't be saved: an account keeps at most 500 recordings" });
    expect(unsaved()).toEqual({});
  });

  it("keeps everything and tries again when the node answers 404 but the workspace is still listed", async () => {
    node.broken.set("endMeeting", () => new NotFound("no such app"));
    node.broken.set("audioPart", () => new NotFound("no such app"));
    await recordAndStop();
    expect(unsaved().m1).toMatchObject({ end: true, audio: true, failures: 1 });
    expect(callAudio.has("m1")).toBe(true);
    expect(status().error ?? null).toBeNull();
    expect(h.alarms.has("sylence-save")).toBe(true);
    expect((h.local.get("sylence:auth") as AuthState).workspace).toEqual(AUTH.workspace);

    node.broken.clear();
    await ringAlarm();
    expect(node.meetings.get("m1")!.ended).toBe(true);
    expect(node.attached).toHaveLength(1);
    expect(unsaved()).toEqual({});
  });

  it("forgets the call when the node answers 404 and the workspace is no longer listed", async () => {
    node.broken.set("endMeeting", () => new NotFound("no such app"));
    node.broken.set("audioPart", () => new NotFound("no such app"));
    node.apps = [];
    await recordAndStop();
    expect(unsaved()).toEqual({});
    expect(callAudio.has("m1")).toBe(false);
    expect(h.alarms.has("sylence-save")).toBe(false);
    expect(status().error).toMatch(/workspace isn't available/);
    expect((h.local.get("sylence:auth") as AuthState).workspace).toBeNull();
  });

  it("keeps the recording, and names the meeting holding it, when another meeting already has it", async () => {
    node.meetings.set("m0", { id: "m0", appId: "app1", title: "Planning", platform: "meet", model: "light", ended: true, durationMs: 1, segments: new Map() });
    node.broken.set("attachAudio", () => new AppError("refused", { code: "InAnotherMeeting", fields: { message: "that recording belongs to another meeting", meetingId: "m0" } }));
    // The first meeting the fake makes is m1 still: m0 was put in by hand.
    await recordAndStop();
    expect(node.attached).toEqual([]);
    expect(callAudio.has("m1")).toBe(true);
    expect(status().audio).toMatchObject({ kept: false, why: expect.stringContaining("“Planning”") });
    expect(unsaved()).toEqual({});
  });
});

describe("service worker: when recording goes wrong", () => {
  it("deletes the empty meeting when the tab can't be captured", async () => {
    h.streamIdError = new Error("Error starting tab capture");
    const r = await request({ type: "start", tabId: 7 });
    expect(r).toEqual({ ok: false, error: "Error starting tab capture" });
    expect(node.deleted).toEqual(["m1"]);
    expect(node.meetings.size).toBe(0);
    expect(status()).toMatchObject({ phase: "error", error: "Error starting tab capture" });
    expect(savedQueue()).toBeUndefined();
    expect(h.offscreenOpen).toBe(false);
    // And a new recording can start afterwards.
    h.streamIdError = null;
    expect((await request({ type: "start", tabId: 7 })).ok).toBe(true);
    expect(status().phase).toBe("loading-model");
  });

  it("deletes the empty meeting when the offscreen page reports a capture error", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "captureError", message: "Could not record the tab: Error starting tab capture" });
    expect(node.deleted).toEqual(["m1"]);
    const st = status();
    expect(st.phase).toBe("error");
    expect(st.error).toBe("Could not record the tab: Error starting tab capture");
    expect(st.meeting).toBeNull();
    expect(savedQueue()).toBeUndefined();
    expect(h.offscreenOpen).toBe(false);
  });

  it("starts no speaker reader and posts no notice when the offscreen page can't record the tab", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, developer: true, announceRecording: true });
    h.offscreen = async (c) => {
      if (c.type === "caps") return { webgpu: false, deviceMemoryGb: 8, cores: 8, cached: ["light"] };
      if (c.type !== "capture") return true;
      // As the page does: it reports the error, then answers false.
      h.listener!({ type: "captureError", message: "Could not record the tab: Error starting tab capture", source: "offscreen" }, {}, () => undefined);
      return false;
    };
    await request({ type: "start", tabId: 7 });
    await settle(40);
    expect(h.injected).toEqual([]);
    expect(h.notices).toEqual([]);
    expect(node.deleted).toEqual(["m1"]);
    expect(status()).toMatchObject({ phase: "error", error: "Could not record the tab: Error starting tab capture", meeting: null });
    expect(h.offscreenOpen).toBe(false);
  });

  it("deletes the empty meeting when the offscreen page is gone before capture", async () => {
    h.offscreen = async (c) => {
      if (c.type === "caps") return { webgpu: false, deviceMemoryGb: 8, cores: 8, cached: ["light"] };
      throw new Error("Receiving end does not exist.");
    };
    const r = await request({ type: "start", tabId: 7 });
    expect(r.ok).toBe(false);
    expect(status().phase).toBe("error");
    expect(node.deleted).toEqual(["m1"]);
    expect(savedQueue()).toBeUndefined();
  });

  it("refuses to record with no speech model downloaded, and starts no meeting", async () => {
    h.offscreen = async (c) => (c.type === "caps" ? { webgpu: false, deviceMemoryGb: 8, cores: 8, cached: [] } : true);
    const r = await request({ type: "start", tabId: 7 });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Download the speech model first/) });
    expect(node.deleted).toEqual([]);
    expect(h.streamIdsTaken).toBe(0);
  });

  it("never downloads a model the device must not run", async () => {
    h.offscreen = async (c) =>
      c.type === "caps" ? { webgpu: true, maxBufferSize: 2 ** 31, deviceMemoryGb: 8, cores: 8, chromeOS: true, cached: [] } : true;
    const r = await request({ type: "preload", tier: "best" });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/isn't available on this device.*Chromebook/) });
    expect(h.toOffscreen.map((c) => c.type)).not.toContain("preload");
  });

  it("shows why when the node refuses to start a meeting", async () => {
    node.offline = 1;
    const r = await request({ type: "start", tabId: 7 });
    expect(r).toEqual({ ok: false, error: "offline" });
    expect(status()).toMatchObject({ phase: "error", error: "offline" });
    // Nothing was captured: no stream id was spent.
    expect(h.streamIdsTaken).toBe(0);
    expect(h.offscreenOpen).toBe(false);
  });

  it("adds the action items said in the meeting when it ends", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    await event(segment("you", 0, "Okay. Eve, can you send the deck to the design team by Friday?"));
    await event(segment("others", 3_000, "Sure. Can you hear me okay?"));
    await event(segment("others", 6_000, "I'll update the pricing page tomorrow."));
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 9_000 });
    expect(status().phase).toBe("saved");
    expect(status().actions).toBe(2);
    expect(node.actions).toEqual([
      { meetingId: "m1", text: "Send the deck to the design team by Friday", assignee: "Eve", sourceSeq: 0 },
      { meetingId: "m1", text: "Update the pricing page tomorrow", assignee: "", sourceSeq: 2 },
    ]);
  });

  it("adds no action items when that is turned off", async () => {
    h.local.set("sylence:settings", { tier: "auto", language: "en", mic: true, pageOverride: "", autoActions: false });
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    await event(segment("you", 0, "Eve, can you send the deck by Friday?"));
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 3_000 });
    expect(status().phase).toBe("saved");
    expect(node.actions).toEqual([]);
  });

  it("stopping before the model is ready still waits for the transcript", async () => {
    await request({ type: "start", tabId: 7 });
    expect(status().phase).toBe("loading-model");
    await request({ type: "stop" });
    expect(status().phase).toBe("stopping");
    // Not saved until the offscreen page says it transcribed everything.
    await settle();
    expect(status().phase).toBe("stopping");
    await event({ type: "model", tier: "light", state: "ready" });
    // Ready while stopping does not flip back to recording.
    expect(status().phase).toBe("stopping");
    await event(segment("others", 0, "captured while loading"));
    await event({ type: "drained", durationMs: 9_000 });
    expect(status().phase).toBe("saved");
    expect(node.texts("m1")).toEqual(["captured while loading"]);
  });

  it("saves the meeting even if the offscreen page does not answer stop", async () => {
    await request({ type: "start", tabId: 7 });
    await event(segment("others", 0, "kept"));
    h.offscreenOpen = false; // crashed
    await request({ type: "stop" });
    await settle(60);
    expect(status().phase).toBe("saved");
    expect(node.meetings.get("m1")!.ended).toBe(true);
    expect(node.texts("m1")).toEqual(["kept"]);
  });

  it("keeps lines the node did not take and says so", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    node.down = true;
    await event(segment("others", 0, "one"));
    await event(segment("others", 2_000, "two"));
    expect(status().uploadError).toBe("node unreachable");
    expect(status().pending).toBe(2);
    await request({ type: "stop" });
    h.listener!({ type: "drained", durationMs: 4_000, source: "offscreen" }, {}, () => undefined);
    await untilSaved();
    const st = status();
    expect(st.phase).toBe("saved");
    expect(st.pending).toBe(2);
    // Kept for later, with the meeting it belongs to, and tried again on an alarm.
    expect(savedQueue()).toMatchObject({ appId: "app1", meetingId: "m1" });
    expect(savedQueue()!.pending.map((s) => s.text)).toEqual(["one", "two"]);
    expect(unsaved().m1).toMatchObject({ lines: 2, end: false, failures: 1, lastError: "node unreachable" });
    expect(h.alarms.get("sylence-save")).toBeGreaterThanOrEqual(unsaved().m1!.retryAt);
    node.down = false;
    await ringAlarm();
    expect(node.texts("m1")).toEqual(["one", "two"]);
    expect(unsaved()).toEqual({});
    expect(savedQueue()).toBeUndefined();
    expect(h.alarms.has("sylence-save")).toBe(false);
  });

  it("sends what an older version left waiting when the browser starts again", async () => {
    h.local.set("sylence:queue", {
      appId: "app1",
      meetingId: "m1",
      nextSeq: 2,
      pending: [
        { seq: 0, startMs: 0, endMs: 1, speaker: "you", text: "left over" },
        { seq: 1, startMs: 1, endMs: 2, speaker: "others", text: "from before" },
      ],
      failures: 3,
      retryAt: Date.now() + 60_000,
      lastError: "offline",
      sent: 0,
    } satisfies QueueState);
    node.meetings.set("m1", { id: "m1", appId: "app1", title: "t", platform: "meet", model: "x", ended: false, durationMs: 1, segments: new Map() });
    for (const l of h.startupListeners) l();
    await settle(40);
    expect(node.texts("m1")).toEqual(["left over", "from before"]);
    expect(node.meetings.get("m1")!.ended).toBe(true);
    expect(h.local.has("sylence:queue")).toBe(false);
    expect(savedQueue()).toBeUndefined();
    expect(unsaved()).toEqual({});
  });

  it("asks whether to stop when the call shows its ended screen, and stops on Stop and save", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    // Another tab's page saying so is not the recorded call.
    h.listener!({ source: "speakers", type: "ended", at: 1, platform: "meet" }, { tab: { id: 8 } }, () => undefined);
    await settle();
    expect(status().callEnded).toBeFalsy();
    h.listener!({ source: "speakers", type: "ended", at: 2, platform: "meet" }, { tab: { id: 7 } }, () => undefined);
    await settle();
    expect(status().callEnded).toBe(true);
    expect(status().phase).toBe("recording");
    expect(h.badge).toBe("END");
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]!.options.buttons?.map((b) => b.title)).toEqual(["Stop and save", "Keep recording"]);
    // Asked once, not again while the question is open.
    h.listener!({ source: "speakers", type: "ended", at: 3, platform: "meet" }, { tab: { id: 7 } }, () => undefined);
    await settle();
    expect(h.notifications).toHaveLength(1);
    for (const l of h.buttonListeners) l("sylence-call-ended", 0);
    await settle();
    expect(status().phase).toBe("stopping");
    expect(status().callEnded).toBe(false);
    expect(h.badge).toBe("");
    expect(h.cleared).toContain("sylence-call-ended");
  });

  it("asks when the recorded tab leaves the call, and Keep recording goes on", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    for (const l of h.updatedListeners) l(7, { url: "https://meet.google.com/abc-defg-hij?authuser=0" });
    await settle();
    expect(status().callEnded).toBeFalsy();
    for (const l of h.updatedListeners) l(7, { url: "https://meet.google.com/landing" });
    await settle();
    expect(status().callEnded).toBe(true);
    await request({ type: "keepRecording" });
    expect(status().callEnded).toBe(false);
    expect(status().phase).toBe("recording");
    expect(h.badge).toBe("");
  });

  it("stops when the meeting tab is closed", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    for (const l of h.removedListeners) l(99);
    await settle();
    expect(status().phase).toBe("recording");
    for (const l of h.removedListeners) l(7);
    await settle();
    expect(status().phase).toBe("stopping");
    expect(h.toOffscreen.at(-1)).toEqual({ target: "offscreen", type: "stop" });
  });

  it("signs out when the node says the session is over", async () => {
    node.signedOut = true;
    const r = await request({ type: "start", tabId: 7 });
    expect(r.ok).toBe(false);
    expect(h.local.has("sylence:auth")).toBe(false);
  });

  it("steps down and shows a notice", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "stepDown", from: "light", to: "ultralight" });
    expect(status().tier).toBe("ultralight");
    expect(status().notice).toMatch(/Switched to/);
  });

  it("shows a model that can't load", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "ultralight", state: "error", error: "no WebAssembly" });
    expect(status().error).toBe("no WebAssembly");
  });

  it("ignores messages from other extensions and commands meant for the offscreen page", async () => {
    const respond = vi.fn();
    expect(h.listener!({ type: "signOut" }, { id: "evil" }, respond)).toBe(false);
    expect(h.listener!({ target: "offscreen", type: "stop" }, { id: "ext" }, respond)).toBe(false);
    expect(respond).not.toHaveBeenCalled();
    expect(h.local.has("sylence:auth")).toBe(true);
  });

  it("dismiss returns to idle", async () => {
    h.streamIdError = new Error("nope");
    await request({ type: "start", tabId: 7 });
    await request({ type: "dismiss" });
    expect(status().phase).toBe("idle");
  });

  describe("checking the session when the popup opens", () => {
    it("signs out an account the node no longer knows, and says why", async () => {
      node.signedOut = true;
      const r = await request({ type: "checkSession" });
      expect(r).toEqual({ ok: true, value: { signedIn: false } });
      expect(h.local.get("sylence:auth") ?? null).toBeNull();
      expect(h.session.get("sylence:signed-out-reason")).toMatch(/Sign in again/);
    });

    it("keeps a live session and unchooses a workspace that is gone", async () => {
      node.apps = [{ appId: "other", name: "Other", package: "com.calimero.sylence" }];
      const r = await request({ type: "checkSession" });
      expect(r).toEqual({ ok: true, value: { signedIn: true } });
      expect((h.local.get("sylence:auth") as AuthState).workspace).toBeNull();
    });

    it("forgets the chosen workspace when the list no longer has it (deleted on the web app)", async () => {
      node.apps = [{ appId: "other", name: "Other", package: "com.calimero.sylence" }];
      const r = await request({ type: "listWorkspaces" });
      expect(r).toEqual({ ok: true, value: [{ appId: "other", name: "Other" }] });
      expect((h.local.get("sylence:auth") as AuthState).workspace).toBeNull();
    });

    it("keeps the workspace it still reaches", async () => {
      await request({ type: "listWorkspaces" });
      expect((h.local.get("sylence:auth") as AuthState).workspace).toEqual(AUTH.workspace);
      await request({ type: "checkSession" });
      expect((h.local.get("sylence:auth") as AuthState).workspace).toEqual(AUTH.workspace);
    });

    it("does not sign out when the node does not answer", async () => {
      node.offline = 1;
      const r = await request({ type: "checkSession" });
      expect(r).toEqual({ ok: true, value: { signedIn: true } });
      expect(h.local.get("sylence:auth")).toEqual(AUTH);
    });
  });

  it("writes no notes with a Smart notes model that isn't downloaded, and says how to get one", async () => {
    h.local.set("sylence:settings", { tier: "auto", language: "en", mic: true, pageOverride: "", autoActions: true, smartNotes: true, notesModel: "auto", improveAfterCall: false });
    h.offscreen = async (c) => (c.type === "caps" ? { webgpu: true, deviceMemoryGb: 8, cores: 8, cached: ["light"], cachedNotes: [] } : true);
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    await event(segment("others", 0, "Eve, can you send the deck by Friday?"));
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 20_000 });
    expect(h.toOffscreen.map((c) => c.type)).not.toContain("notes");
    // Cloud AI is offered only once it can be chosen; while it is coming soon the download is the one way.
    expect(status().notesBy).toEqual({
      kind: "phrases",
      why: CLOUD_AI_READY
        ? "No summary yet: download the Smart notes model in Settings, or choose Cloud AI there (nothing to download)."
        : "No summary yet: download the Smart notes model in Settings.",
    });
  });

  describe.skipIf(!CLOUD_AI_READY)("notes written by Cloud AI", () => {
    beforeEach(() => {
      h.local.set("sylence:settings", { tier: "auto", language: "en", mic: true, pageOverride: "", autoActions: true, smartNotes: true, notesModel: "auto", engine: "cloud", improveAfterCall: false });
    });
    const recordAndStop = async () => {
      await request({ type: "start", tabId: 7 });
      await event({ type: "model", tier: "light", state: "ready" });
      await event(segment("others", 0, "Eve, can you send the deck by Friday?"));
      await request({ type: "stop" });
      await event({ type: "drained", durationMs: 20_000 });
    };

    it("asks Cloud AI through the workspace and downloads no model", async () => {
      await recordAndStop();
      expect(node.aiAsked).toEqual([{ meetingId: "m1", model: "z-ai/glm-5.3-flash" }]);
      expect(h.toOffscreen.map((c) => c.type)).not.toContain("notes");
      expect(status().notesBy).toEqual({ kind: "cloud", queued: 3 });
      expect(node.actions).toEqual([]);
    });

    it("asks again with the same key when the node is briefly unavailable, so it is charged once", async () => {
      node.broken.set("analyzeWithAi", () => {
        node.broken.delete("analyzeWithAi");
        return new UnavailableError("UNAVAILABLE", "rolling out");
      });
      await request({ type: "start", tabId: 7 });
      await event({ type: "model", tier: "light", state: "ready" });
      await event(segment("others", 0, "Eve, can you send the deck by Friday?"));
      await request({ type: "stop" });
      // The wait before asking again runs on fake time.
      h.listener!({ type: "drained", durationMs: 20_000, source: "offscreen" }, {}, () => undefined);
      await untilSaved();
      const keys = node.keys.get("analyzeWithAi")!;
      expect(keys).toHaveLength(2);
      expect(keys[0]).toBeTruthy();
      expect(keys[1]).toBe(keys[0]);
      expect(node.aiAsked).toHaveLength(1);
      expect(status().notesBy).toEqual({ kind: "cloud", queued: 3 });
    });

    it("does not ask again after a refusal", async () => {
      node.broken.set("analyzeWithAi", () => new AppError("refused", { code: "CloudAi", fields: { code: "NoCredits", fatal: true, message: "no credits" } }));
      await recordAndStop();
      expect(node.keys.get("analyzeWithAi")).toHaveLength(1);
      expect(node.aiAsked).toEqual([]);
      expect(status().notesBy).toMatchObject({ kind: "phrases" });
    });

    it("falls back to phrase matching when the node refuses", async () => {
      node.aiRefused = "403 FORBIDDEN";
      await recordAndStop();
      expect(status().notesBy).toMatchObject({ kind: "phrases", why: expect.stringMatching(/Cloud AI couldn't be asked/) });
      expect(node.actions.map((a) => a.text)).toEqual(["Send the deck by Friday"]);
    });
  });

  describe.skipIf(CLOUD_AI_READY)("while Cloud AI is coming soon", () => {
    it("a kept Cloud AI choice records, transcribes and writes notes on this laptop, and never asks Cloud AI", async () => {
      h.local.set("sylence:settings", { tier: "auto", language: "en", mic: true, pageOverride: "", autoActions: true, smartNotes: true, notesModel: "auto", engine: "cloud", improveAfterCall: false });
      await request({ type: "start", tabId: 7 });
      expect(status().engine).toBe("local");
      expect(h.toOffscreen.find((c) => c.type === "capture")).toMatchObject({ engine: "local" });
      await event({ type: "model", tier: "light", state: "ready" });
      await event(segment("others", 0, "Eve, can you send the deck by Friday?"));
      await request({ type: "stop" });
      await event({ type: "drained", durationMs: 20_000 });
      expect(node.aiAsked).toEqual([]);
      expect(node.pieceSends).toEqual([]);
      expect(status().notesBy?.kind).not.toBe("cloud");
    });

    it("a request for the credits page opens the web app instead: nothing to buy", async () => {
      h.local.set("sylence:auth", { ...AUTH, page: { origin: "https://abc.apps.calimero.network", version: "0.0.1" } });
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ versions: ["0.0.1"], deployments: [{ id: "d1", version: "0.0.1" }] })));
      try {
        await request({ type: "openWebApp", action: "credits" });
        expect(h.created.at(-1)).not.toMatch(/#\/plan$/);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe("notes written by the model on this laptop", () => {
    // Smart notes are experimental and off by default: these turn them on.
    beforeEach(() => {
      h.local.set("sylence:settings", {
        tier: "auto",
        language: "en",
        mic: true,
        pageOverride: "",
        autoActions: true,
        smartNotes: true,
        notesModel: "auto",
        improveAfterCall: false,
      });
    });

    const gpu = (answer: (lines: { text: string }[]) => Event) => {
      h.offscreen = async (c) => {
        if (c.type === "caps") return { webgpu: true, deviceMemoryGb: 8, cores: 8, cached: ["light"], cachedNotes: ["small", "better"] };
        if (c.type === "notes") {
          setTimeout(() => {
            void event({ type: "notesProgress", model: c.model, fraction: 0.5, step: "write" });
            void event(answer(c.lines));
          }, 0);
        }
        return true;
      };
    };
    const record = async (lines: string[]) => {
      await request({ type: "start", tabId: 7 });
      await event({ type: "model", tier: "light", state: "ready" });
      for (const [i, t] of lines.entries()) await event(segment(i % 2 ? "others" : "you", i * 3_000, t));
      await request({ type: "stop" });
      await event({ type: "drained", durationMs: 9_000 });
      await settle(80);
    };

    it("adds the model's summary and tasks, with owners and due dates", async () => {
      let asked: { text: string }[] = [];
      gpu((lines) => {
        asked = lines;
        return {
          type: "notes",
          notes: {
            summary: "The team reviewed the launch and agreed who writes the notes and tests Brave.",
            actions: [
              { text: "Write the release notes", assignee: "Eve", due: "Thursday" },
              { text: "Test Brave shields", assignee: "John", due: "today" },
            ],
          },
        } as Event;
      });
      await record(["Let's go through the launch.", "Eve will write the notes by Thursday and John tests Brave today."]);
      const notesCmd = h.toOffscreen.find((c) => c.type === "notes") as Extract<OffscreenCommand, { type: "notes" }>;
      // Automatic picks the 0.5B even on an 8 GB laptop: the 1.5B can't load in a browser.
      expect(notesCmd.model).toBe("small");
      expect(asked.map((l) => l.text)).toHaveLength(2);
      expect(node.actions.map((a) => [a.text, a.assignee])).toEqual([
        ["Write the release notes (by Thursday)", "Eve"],
        ["Test Brave shields (by today)", "John"],
      ]);
      expect(node.meetings.get("m1")!.summary).toMatch(/reviewed the launch/);
      const st = status();
      expect(st.phase).toBe("saved");
      expect(st.actions).toBe(2);
      expect(st.wroteSummary).toBe(true);
      expect(st.notesBy).toEqual({ kind: "model", model: "small" });
      expect(st.notes).toBeNull();
      expect(h.offscreenOpen).toBe(false);
    });

    it("falls back to phrase matching when the model fails", async () => {
      gpu(() => ({ type: "notesError", error: "WebGPU device lost" }) as Event);
      await record(["Eve, can you send the deck by Friday?", "Sure."]);
      expect(status().phase).toBe("saved");
      expect(node.actions.map((a) => a.text)).toEqual(["Send the deck by Friday"]);
      expect(status().wroteSummary).toBe(false);
      expect(status().notesBy).toEqual({ kind: "phrases", why: "The notes model failed: WebGPU device lost" });
      expect(logLines().some((l) => l.includes("phrase matching instead"))).toBe(true);
    });

    it("lets phrase matching look when the model finds no task", async () => {
      gpu(() => ({ type: "notes", notes: { summary: "Short.", actions: [] } }) as Event);
      await record(["Eve, can you send the deck by Friday?", "Sure."]);
      expect(node.actions.map((a) => a.text)).toEqual(["Send the deck by Friday"]);
      // One word is a title, not a summary.
      expect(node.meetings.get("m1")!.summary).toBe("");
    });

    it("never asks the model without WebGPU", async () => {
      await record(["Eve, can you send the deck by Friday?", "Sure."]);
      expect(h.toOffscreen.some((c) => c.type === "notes")).toBe(false);
      expect(node.actions).toHaveLength(1);
      expect(status().notesBy).toEqual({ kind: "phrases", why: "This browser doesn't offer WebGPU, which Smart notes need." });
    });
  });
});

describe("service worker: the transcript redone after the call", () => {
  const redo = (answer: (c: OffscreenCommand) => Event | null) => {
    h.offscreen = async (c) => {
      // Records with Moonshine base (downloaded); the second pass uses turbo (downloaded too).
      if (c.type === "caps") return { webgpu: true, deviceMemoryGb: 8, cores: 8, cached: ["best", "light"] };
      const e = answer(c);
      if (e) {
        setTimeout(() => {
          void event({ type: "improveProgress", step: "transcribe", fraction: 0.5 });
          void event(e);
        }, 0);
      }
      return true;
    };
  };
  const record = async (lines: string[], retries = false) => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "best", state: "ready" });
    for (const [i, t] of lines.entries()) await event(segment(i % 2 ? "others" : "you", i * 3_000, t));
    await request({ type: "stop" });
    if (retries) {
      h.listener!({ type: "drained", durationMs: 9_000, source: "offscreen" }, {}, () => undefined);
      await untilSaved();
      return;
    }
    await event({ type: "drained", durationMs: 9_000 });
    await settle(80);
  };

  it("replaces the live lines with the second pass, then finds action items in it", async () => {
    redo((c) =>
      c.type === "improve"
        ? ({
            type: "improved",
            startedAt: 0,
            lines: [
              { speaker: "others", startMs: 0, endMs: 2_000, text: "Eve, can you send the deck by Friday?" },
              { speaker: "you", startMs: 2_500, endMs: 4_000, text: "Sure, I will." },
            ],
          } as Event)
        : null,
    );
    await record(["Anna can you sand the deck", "sure"]);
    expect(h.toOffscreen.find((c) => c.type === "improve")).toEqual({ target: "offscreen", type: "improve", language: "en" });
    expect(node.texts("m1")).toEqual(["Eve, can you send the deck by Friday?", "Sure, I will."]);
    expect(node.dropCalls).toEqual([[0, 2]]);
    expect(node.actions.map((a) => a.text)).toEqual(["Send the deck by Friday"]);
    const st = status();
    expect(st.phase).toBe("saved");
    expect(st.improved).toEqual({ done: true });
    expect(st.improve).toBeNull();
  });

  it("still runs when Chrome restarted the service worker during the call", async () => {
    redo((c) =>
      c.type === "improve"
        ? ({ type: "improved", startedAt: 0, lines: [{ speaker: "others", startMs: 0, endMs: 2_000, text: "Hello there, everyone." }] } as Event)
        : null,
    );
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "best", state: "ready" });
    await event(segment("others", 0, "Hello there everyone."));
    // A new worker over the same storage, the offscreen page still recording.
    const { local, session, offscreen } = h;
    vi.resetModules();
    h = installChrome();
    for (const [k, v] of local) h.local.set(k, v);
    for (const [k, v] of session) h.session.set(k, v);
    h.offscreen = offscreen;
    h.offscreenOpen = true;
    await import("./index");
    await settle();
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 9_000 });
    await settle(80);
    expect(h.toOffscreen.some((c) => c.type === "improve")).toBe(true);
    expect(status().improved).toEqual({ done: true });
  });

  it("keeps the live transcript when the second pass fails", async () => {
    redo((c) => (c.type === "improve" ? ({ type: "improveError", error: "WebGPU device lost" } as Event) : null));
    await record(["Eve, can you send the deck by Friday?", "Sure."]);
    expect(node.texts("m1")).toEqual(["Eve, can you send the deck by Friday?", "Sure."]);
    expect(node.dropCalls).toEqual([]);
    expect(status().improved).toEqual({ done: false, why: "The second pass failed: WebGPU device lost" });
    expect(node.actions.map((a) => a.text)).toEqual(["Send the deck by Friday"]);
  });

  it("drops what it sent when the upload fails halfway, and keeps the live lines", async () => {
    redo((c) => {
      if (c.type !== "improve") return null;
      const lines = Array.from({ length: 150 }, (_, i) => ({ speaker: "others", startMs: i * 1_000, endMs: i * 1_000 + 900, text: `line ${i}` }));
      return { type: "improved", startedAt: 0, lines } as Event;
    });
    type Append = ReturnType<FakeNode["app"]>["appendSegments"];
    let calls = 0;
    const realApp = node.app.bind(node);
    node.app = (id: string) => {
      const a = realApp(id);
      return {
        ...a,
        appendSegments: async (x: Parameters<Append>[0]) => {
          calls++;
          // The live upload and the first batch of the redo go through; the second batch never does.
          if (x.segments.some((s) => s.seq >= 102)) throw new Error("offline");
          return a.appendSegments(x);
        },
      };
    };
    await record(["one live line", "two live lines"], true);
    expect(calls).toBeGreaterThan(2);
    expect(node.texts("m1")).toEqual(["one live line", "two live lines"]);
    expect(node.dropCalls).toEqual([[2, 0xffffffff]]);
    expect(status().improved).toEqual({ done: false, why: "The live transcript was kept: the improved one couldn't be saved." });
  });

  const improvedLines = (c: OffscreenCommand) =>
    c.type === "improve"
      ? ({
          type: "improved",
          startedAt: 0,
          lines: [
            { speaker: "others", startMs: 0, endMs: 2_000, text: "Eve, can you send the deck by Friday?" },
            { speaker: "you", startMs: 2_500, endMs: 4_000, text: "Sure, I will." },
          ],
        } as Event)
      : null;

  it("keeps both transcripts when dropping the live one fails, and drops it on a later try", async () => {
    redo(improvedLines);
    node.broken.set("dropSegments", () => new Error("503 Service Unavailable"));
    await record(["Anna can you sand the deck", "sure"], true);
    expect(node.texts("m1")).toEqual(["Anna can you sand the deck", "sure", "Eve, can you send the deck by Friday?", "Sure, I will."]);
    // Never rolled back: the improved lines are all there.
    expect(node.dropCalls.every(([from]) => from === 0)).toBe(true);
    expect(status().improved).toMatchObject({ done: false, why: expect.stringMatching(/will finish/) });
    expect(unsaved().m1).toMatchObject({ improve: { base: 2, keep: "improved" } });
    node.broken.delete("dropSegments");
    await ringAlarm();
    expect(node.texts("m1")).toEqual(["Eve, can you send the deck by Friday?", "Sure, I will."]);
    expect(unsaved()).toEqual({});
  });

  it("keeps the live transcript when it was edited on the page during the second pass", async () => {
    redo((c) => {
      if (c.type === "improve") node.meetings.get("m1")!.segments.get(1)!.edited = true;
      return improvedLines(c);
    });
    await record(["Anna can you sand the deck", "sure"]);
    expect(node.texts("m1")).toEqual(["Anna can you sand the deck", "sure"]);
    expect(node.dropCalls).toEqual([[2, 0xffffffff]]);
    expect(status().improved).toMatchObject({ done: false, why: expect.stringMatching(/edited on the page/) });
  });

  it("does not try without WebGPU, or when turned off", async () => {
    await record(["Hello there everyone."]);
    expect(h.toOffscreen.some((c) => c.type === "improve")).toBe(false);
    expect(status().improved).toEqual({ done: false, why: "This browser doesn't offer WebGPU, which the second pass needs." });
  });

  it("is skipped when turned off", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, improveAfterCall: false });
    redo(() => null);
    await record(["Hello there everyone."]);
    expect(h.toOffscreen.some((c) => c.type === "improve")).toBe(false);
    expect(status().improved).toBeNull();
  });
});

describe("service worker: every kind of call", () => {
  const T0 = 2_000_000;
  const CALLS = [
    { url: "https://meet.google.com/abc-defg-hij", title: "Meet - Weekly sync", platform: "meet", meeting: "Weekly sync", reader: true },
    { url: "https://app.zoom.us/wc/81234567890/join", title: "Zoom Meeting", platform: "zoom", meeting: null, reader: true },
    { url: "https://us02web.zoom.us/j/81234567890", title: "Design review - Zoom", platform: "zoom", meeting: "Design review", reader: true },
    { url: "https://teams.microsoft.com/v2/#/meetup-join/19:abc", title: "Planning | Microsoft Teams", platform: "teams", meeting: "Planning", reader: true },
    { url: "https://teams.live.com/meet/9381234", title: "Microsoft Teams", platform: "teams", meeting: null, reader: true },
    { url: "https://meet.jit.si/SylenceStandup", title: "SylenceStandup | Jitsi Meet", platform: "other", meeting: "SylenceStandup | Jitsi Meet", reader: false },
    { url: "https://acme.webex.com/meet/ana", title: "Cisco Webex", platform: "other", meeting: "Cisco Webex", reader: false },
    { url: "https://whereby.com/acme-team", title: "acme-team | Whereby", platform: "other", meeting: "acme-team | Whereby", reader: false },
    { url: "https://app.slack.com/huddle/T01/C02", title: "Huddle in #general - Slack", platform: "other", meeting: "Huddle in #general - Slack", reader: false },
  ] as const;

  for (const call of CALLS) {
    it(`${call.platform}: ${new URL(call.url).hostname} records, names and saves`, async () => {
      h.tab = { url: call.url, title: call.title };
      await request({ type: "start", tabId: 7 });
      const m = node.meetings.get("m1")!;
      expect(m.platform).toBe(call.platform);
      if (call.meeting) expect(m.title).toBe(call.meeting);
      else expect(m.title.length).toBeGreaterThan(0);
      // The speaker reader goes only into the call sites it knows.
      expect(h.injected).toEqual(call.reader ? [7] : []);
      await event({ type: "model", tier: "light", state: "ready" });
      if (call.reader) await speakers(T0, ["Eve"], { participants: ["Eve", "Alex"], self: "Alex" });
      await event(segment("others", 0, "We should ship on Thursday.", T0));
      await event(segment("you", 3_000, "Agreed.", T0));
      const lines = [...m.segments.values()].sort((a, b) => a.seq - b.seq);
      expect(lines.map((l) => l.text)).toEqual(["We should ship on Thursday.", "Agreed."]);
      expect(lines.map((l) => l.name)).toEqual(call.reader ? ["Eve", "Alex"] : ["", ""]);
      await request({ type: "stop" });
      await event({ type: "drained", durationMs: 6_000 });
      await settle(40);
      expect(status().phase).toBe("saved");
      expect(m.ended).toBe(true);
    });
  }
});

describe("service worker: speaker names", () => {
  const T0 = 1_000_000;

  it("names each line after who the call page showed talking", async () => {
    await request({ type: "start", tabId: 7 });
    expect(h.injected).toEqual([7]);
    await event({ type: "model", tier: "light", state: "ready" });
    await speakers(T0, ["Eve"], { participants: ["Eve", "John", "Alex"], self: "Alex" });
    await speakers(T0 + 3_000, []);
    await speakers(T0 + 4_000, ["John"]);
    await speakers(T0 + 7_000, ["Alex"]);
    await event(segment("others", 0, "Hi, Eve here", T0));
    await event(segment("others", 4_100, "John speaking", T0));
    await event(segment("you", 7_200, "And me", T0));
    const lines = [...node.meetings.get("m1")!.segments.values()].sort((a, b) => a.seq - b.seq);
    expect(lines.map((l) => l.name)).toEqual(["Eve", "John", "Alex"]);
    expect(status().lines.map((l) => l.name)).toEqual(["Eve", "John", "Alex"]);
    expect(status().speakers).toMatchObject({ via: "meet-tiles", participants: 3, self: "Alex" });

    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 9_000 });
    expect(h.tabMessages).toContainEqual({ tabId: 7, message: { target: "speakers", type: "stop" } });
  });

  it("names the recorder's lines with their name in the org when the call page doesn't show it", async () => {
    node.apps = [{ appId: "app1", name: "Team", package: "com.calimero.sylence", org: "org1" } as never];
    node.names = { [AUTH.accountId]: { name: "Alex" } };
    h.tab = { url: "https://app.zoom.us/wc/81234567890/join", title: "Sync - Zoom" };
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    // Zoom says who is talking, never who "you" are; the recorder's own name in it is left out of the call's lines.
    await speakers(T0, ["Alex", "Eve"], { participants: ["Eve", "Alex"] });
    await event(segment("others", 0, "Hi from Eve", T0));
    await event(segment("you", 3_000, "And me", T0));
    const lines = [...node.meetings.get("m1")!.segments.values()].sort((a, b) => a.seq - b.seq);
    expect(lines.map((l) => l.name)).toEqual(["Eve", "Alex"]);
  });

  it("presenting: the call tab's other frames, saying nothing, don't cut off who is talking", async () => {
    // Nora records a call with John and Milton, then presents: Meet adds frames
    // that see no participants, and the call tab goes to the background.
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    const people = { participants: ["Nora", "John", "Milton"], self: "Nora" };
    await speakers(T0, ["John"], people);
    await event(segment("others", 0, "Before the share", T0));
    // John keeps talking (the main frame sends nothing new); the empty frames do.
    await speakers(T0 + 500, [], { frame: 3, hidden: true });
    await event(segment("others", 3_200, "John while Nora presents", T0));
    await speakers(T0 + 6_000, ["Milton"], { ...people, hidden: true });
    await speakers(T0 + 6_300, [], { frame: 5 });
    await event(segment("others", 9_000, "Milton while Nora presents", T0));
    await speakers(T0 + 12_000, ["John"], people);
    await event(segment("others", 12_100, "After the share", T0));
    const lines = [...node.meetings.get("m1")!.segments.values()].sort((a, b) => a.seq - b.seq);
    expect(lines.map((l) => l.name)).toEqual(["John", "John", "Milton", "John"]);
  });

  it("presenting: a frame that does see the call adds its people to the main frame's", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    await speakers(T0, [], { participants: ["Nora", "John"], self: "Nora" });
    await speakers(T0 + 1_000, ["Milton"], { participants: ["Milton"], frame: 2 });
    await event(segment("others", 1_100, "From the other frame", T0));
    expect([...node.meetings.get("m1")!.segments.values()][0]!.name).toBe("Milton");
    expect(status().speakers).toMatchObject({ participants: 3, self: "Nora" });
  });

  it("tells the call it's recorded: one note in the call's chat when recording starts (developer setting)", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, developer: true, announceRecording: true });
    await request({ type: "start", tabId: 7 });
    await settle();
    expect(h.notices).toHaveLength(1);
    const [platform, text] = h.notices[0]!.args as [string, string];
    expect(h.notices[0]!.tabId).toBe(7);
    expect(platform).toBe("meet");
    expect(text).toMatch(/^This call is being recorded and transcribed with Sylence\./);
    expect(text).toContain("https://calimero.network");
    // The page here is a development one: its address never goes in a call's chat.
    expect(text).not.toContain("localhost");
    // Posted: the meeting says the call was told.
    await vi.waitFor(() => expect(node.notified).toEqual(["m1"]));
  });

  it("tells the call the public Sylence page, when that is the page", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, developer: true, announceRecording: true });
    h.local.set("sylence:auth", { ...AUTH, page: { origin: "https://abc.apps.calimero.network", version: "1.2.0" } });
    // Signed in at 1.2.0; the host has since deployed 1.3.0.
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ versions: ["1.2.0", "1.3.0"], deployments: [{ version: "1.3.0" }] })));
    try {
      await request({ type: "start", tabId: 7 });
      await vi.waitFor(() => expect(h.notices).toHaveLength(1));
      expect(h.notices[0]!.args[1]).toContain("Sylence: https://abc.apps.calimero.network/1.3.0/");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens the web app at the release the host serves now, not the one saved at sign-in", async () => {
    h.local.set("sylence:auth", { ...AUTH, page: { origin: "https://abc.apps.calimero.network", version: "0.0.1" } });
    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ versions: ["0.0.1", "0.0.3"], deployments: [{ id: "d1", version: "0.0.3" }] })),
    );
    try {
      await request({ type: "openWebApp", appId: "app1" });
      expect(h.created.at(-1)).toBe("https://abc.apps.calimero.network/0.0.3/#/w/app1");
      await request({ type: "openWebApp", appId: "app1", action: "delete" });
      expect(h.created.at(-1)).toBe("https://abc.apps.calimero.network/0.0.3/#/w/app1/delete");
      // Kept: the next link starts from it.
      expect((h.local.get("sylence:auth") as { page: { version: string } }).page.version).toBe("0.0.3");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("developer mode: a note that isn't posted logs what the call page showed; otherwise only the outcome", async () => {
    const probe = 'toggle=attr button[data-panel-id="2"] panel=none input=none send=none boxes=none';
    h.noticeReport = { result: "no-chat-box", probe };
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, developer: true, announceRecording: true });
    await request({ type: "start", tabId: 7 });
    await vi.waitFor(() => expect(logLines().some((l) => l.includes(`notice: no-chat-box (${probe})`))).toBe(true));
    expect(h.notices[0]!.args[3]).toBe(true);
    expect(node.notified).toEqual([]);
  });

  it("out of developer mode the notice log is only the outcome, and the tab is not asked for more", async () => {
    h.noticeReport = { result: "no-chat-box", probe: "toggle=none" };
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, developer: false, announceRecording: true });
    await request({ type: "start", tabId: 7 });
    await vi.waitFor(() => expect(logLines().some((l) => l.endsWith("notice: no-chat-box"))).toBe(true));
    expect(h.notices[0]!.args[3]).toBe(false);
    expect(logLines().some((l) => l.includes("toggle="))).toBe(false);
  });

  it("posts no note with the setting off", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, developer: true, announceRecording: false });
    await request({ type: "start", tabId: 7 });
    await settle();
    expect(h.notices).toHaveLength(0);
  });

  it("records silently by default: no note, and everyone's lines are still recorded and named", async () => {
    await request({ type: "start", tabId: 7 });
    expect(h.injected).toEqual([7]);
    await event({ type: "model", tier: "light", state: "ready" });
    await speakers(T0, ["Eve"], { participants: ["Eve", "Alex"], self: "Alex" });
    await event(segment("others", 0, "Hi, Eve here", T0));
    await event(segment("you", 3_000, "Hello Eve", T0));
    await settle();
    expect(h.notices).toHaveLength(0);
    expect(node.notified).toEqual([]);
    const lines = [...node.meetings.get("m1")!.segments.values()].sort((a, b) => a.seq - b.seq);
    expect(lines.map((l) => [l.speaker, l.name, l.text])).toEqual([
      ["others", "Eve", "Hi, Eve here"],
      ["you", "Alex", "Hello Eve"],
    ]);
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 6_000 });
    await settle(40);
    expect(status().phase).toBe("saved");
    expect(node.meetings.get("m1")!.ended).toBe(true);
  });

  it("posts the note with developer mode off (no `developer` key stored)", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, announceRecording: true });
    await request({ type: "start", tabId: 7 });
    await settle();
    expect(h.notices).toHaveLength(1);
    await vi.waitFor(() => expect(node.notified).toEqual(["m1"]));
  });

  it("posts the note after developer mode is turned off, or its sign-in page cleared", async () => {
    for (const off of [{ developer: false }, { pageOverride: "" }]) {
      await boot();
      h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, announceRecording: true, ...off });
      await request({ type: "start", tabId: 7 });
      await settle();
      expect(h.notices).toHaveLength(1);
    }
  });

  it("posts the note on every start: a second recording in the same call is announced too", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, announceRecording: true });
    for (const n of [1, 2]) {
      await request({ type: "start", tabId: 7 });
      await settle();
      expect(h.notices).toHaveLength(n);
      expect(h.notices.at(-1)!.tabId).toBe(7);
      await request({ type: "stop" });
      await event({ type: "drained", durationMs: 1_000 });
      await settle(40);
      expect(status().phase).toBe("saved");
    }
  });

  it("posts the note after the service worker restarts", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, announceRecording: true });
    await request({ type: "start", tabId: 7 });
    await settle();
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 1_000 });
    await settle(40);
    expect(h.notices).toHaveLength(1);
    // A new worker over the same storage.
    const local = new Map(h.local);
    vi.resetModules();
    h = installChrome();
    for (const [k, v] of local) h.local.set(k, v);
    await import("./index");
    await request({ type: "start", tabId: 7 });
    await settle();
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]!.tabId).toBe(7);
  });

  /** A new worker over `local` (what an earlier version left in storage). */
  async function workerOver(local: Map<string, unknown>): Promise<void> {
    vi.resetModules();
    h = installChrome();
    for (const [k, v] of local) h.local.set(k, v);
    await import("./index");
    await settle();
  }

  it("turns the note off once for an existing install, then keeps the person's choice across restarts", async () => {
    // Left by an earlier version: the notice on, no migration yet.
    await workerOver(new Map<string, unknown>([["sylence:auth", AUTH], ["sylence:settings", { ...DEFAULT_SETTINGS, developer: true, announceRecording: true }]]));
    expect(h.local.get("sylence:settings")).toMatchObject({ developer: true, announceRecording: false });
    expect(h.local.get("sylence:settings-version")).toBe(SETTINGS_VERSION);
    await request({ type: "start", tabId: 7 });
    await settle();
    expect(h.notices).toHaveLength(0);
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 1_000 });
    await settle(40);
    // The person turns it on again: kept, and posted, also after a restart.
    h.local.set("sylence:settings", { ...(h.local.get("sylence:settings") as object), announceRecording: true });
    for (let restart = 0; restart < 2; restart++) {
      await workerOver(new Map(h.local));
      expect(h.local.get("sylence:settings")).toMatchObject({ announceRecording: true });
      await request({ type: "start", tabId: 7 });
      await settle();
      expect(h.notices).toHaveLength(1);
      await request({ type: "stop" });
      await event({ type: "drained", durationMs: 1_000 });
      await settle(40);
    }
  });

  it("a new install starts with the note off and is marked migrated", async () => {
    await workerOver(new Map<string, unknown>([["sylence:auth", AUTH]]));
    expect(h.local.get("sylence:settings-version")).toBe(SETTINGS_VERSION);
    expect(h.local.get("sylence:settings")).toBeUndefined();
    await request({ type: "start", tabId: 7 });
    await settle();
    expect(h.notices).toHaveLength(0);
  });

  it("never posts the note with the setting off, developer mode or not", async () => {
    for (const dev of [{}, { developer: false }, { developer: true }]) {
      await boot();
      h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, ...dev });
      await request({ type: "start", tabId: 7 });
      await settle();
      expect(h.notices).toHaveLength(0);
    }
  });

  it("Meet: someone with the recorder's Google account name is still named; the account names only the recorder's lines", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    // The recorder's own tile says "You" (no name); the other person goes by the same name.
    h.listener!(
      { source: "speakers", type: "speakers", at: T0, platform: "meet", speaking: [], participants: ["Nora"], self: null, account: "Nora", via: null },
      { tab: { id: 7 }, frameId: 0 },
      () => undefined,
    );
    await settle();
    await event(segment("others", 0, "Can you hear me?", T0));
    await event(segment("you", 3_000, "Yes", T0));
    const lines = [...node.meetings.get("m1")!.segments.values()].sort((a, b) => a.seq - b.seq);
    expect(lines.map((l) => l.name)).toEqual(["Nora", "Nora"]);
  });

  it("Meet: the recorder's lines carry their name in the call, not their profile name or \"You\"", async () => {
    // The recorder's Sylence profile name is "sam"; in Meet they are "Sam Taylor", his own tile says "You".
    node.apps = [{ appId: "app1", name: "Team", package: "com.calimero.sylence", org: "org1" } as never];
    node.names = { [AUTH.accountId]: { name: "sam" } };
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    const { newReaderState, readSpeakers } = await import("../lib/speakers");
    const doc = new DOMParser().parseFromString(
      `<body>
        <div data-participant-id="me"><div class="zWGUib">You</div><div data-self-name="You">Sam Taylor</div></div>
        <div data-participant-id="j"><div class="zWGUib">John</div></div>
        <div role="listitem" data-participant-id="me" aria-label="Sam Taylor"><span>Sam Taylor</span><span>(You)</span></div>
      </body>`,
      "text/html",
    );
    const sample = readSpeakers(doc, "meet", newReaderState(), T0);
    h.listener!({ source: "speakers", type: "speakers", at: T0, platform: "meet", ...sample }, { tab: { id: 7 }, frameId: 0 }, () => undefined);
    await settle();
    await event(segment("others", 0, "Can you hear me?", T0));
    await event(segment("you", 3_000, "Yes, loud and clear", T0));
    const lines = [...node.meetings.get("m1")!.segments.values()].sort((a, b) => a.seq - b.seq);
    expect(lines.map((l) => l.name)).toEqual(["John", "Sam Taylor"]);
    expect(status().lines.map((l) => l.name)).toEqual(["John", "Sam Taylor"]);
    // The notes prompt speaks of him by that name too.
    const { condense } = await import("../lib/notes");
    expect(condense(lines)).toEqual(["John: Can you hear me?", "Sam Taylor: Yes, loud and clear"]);
  });

  it("Meet: the Google account seen before the call names the recorder's lines when recording again in that tab", async () => {
    node.apps = [{ appId: "app1", name: "Team", package: "com.calimero.sylence", org: "org1" } as never];
    node.names = { [AUTH.accountId]: { name: "sam" } };
    await request({ type: "start", tabId: 7 });
    h.listener!(
      { source: "speakers", type: "speakers", at: T0, platform: "meet", speaking: [], participants: [], self: null, account: "Sam Taylor", via: null },
      { tab: { id: 7 }, frameId: 0 },
      () => undefined,
    );
    await settle();
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 1_000 });
    await settle(40);
    // In the call now: the account button is gone, the page names no one.
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    await speakers(T0, [], { participants: ["John"] });
    await event(segment("you", 0, "Hello", T0));
    const id = [...node.meetings.keys()].at(-1)!;
    expect([...node.meetings.get(id)!.segments.values()].map((l) => l.name)).toEqual(["Sam Taylor"]);
  });

  it("developer mode: the log says which source named the recorder, or what the page showed when none did", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, developer: true });
    await request({ type: "start", tabId: 7 });
    h.listener!(
      { source: "speakers", type: "speakers", at: T0, platform: "meet", speaking: [], participants: ["Sam Taylor"], self: "Sam Taylor", selfVia: "self-tile-controls", via: null },
      { tab: { id: 7 }, frameId: 0 },
      () => undefined,
    );
    h.listener!({ source: "speakers", type: "selfProbe", at: T0, platform: "meet", probe: "tiles=2 data-self-name=0" }, { tab: { id: 7 }, frameId: 0 }, () => undefined);
    await settle();
    expect(logLines().some((l) => l.includes('recorder "Sam Taylor" from self-tile-controls'))).toBe(true);
    expect(logLines().some((l) => l.includes("no name for the recorder on the page") && l.includes("tiles=2 data-self-name=0"))).toBe(true);
  });

  it("out of developer mode the log keeps no names", async () => {
    await request({ type: "start", tabId: 7 });
    h.listener!(
      { source: "speakers", type: "speakers", at: T0, platform: "meet", speaking: [], participants: ["Sam Taylor"], self: "Sam Taylor", selfVia: "self-tile-controls", via: null },
      { tab: { id: 7 }, frameId: 0 },
      () => undefined,
    );
    h.listener!({ source: "speakers", type: "selfProbe", at: T0, platform: "meet", probe: "tiles=2 John" }, { tab: { id: 7 }, frameId: 0 }, () => undefined);
    await settle();
    expect(logLines().some((l) => l.includes("Sam Taylor") || l.includes("tiles=2"))).toBe(false);
  });

  it("ignores a reader in another tab, and leaves lines unnamed without one", async () => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "light", state: "ready" });
    await speakers(T0, ["Eve"], { tab: 8 });
    await event(segment("others", 0, "Who am I", T0));
    expect([...node.meetings.get("m1")!.segments.values()][0]!.name).toBe("");
  });

  it("names nobody when speaker names are turned off", async () => {
    h.local.set("sylence:settings", { tier: "auto", language: "en", mic: true, pageOverride: "", autoActions: true, speakerNames: false });
    await request({ type: "start", tabId: 7 });
    expect(h.injected).toEqual([]);
    await event({ type: "model", tier: "light", state: "ready" });
    await speakers(T0, ["Eve"]);
    await event(segment("others", 0, "Hello", T0));
    expect([...node.meetings.get("m1")!.segments.values()][0]!.name).toBe("");
  });
});

describe.skipIf(!CLOUD_AI_READY)("service worker: live Cloud AI transcription", () => {
  const T0 = 1_000_000;
  const piece = (speaker: "you" | "others", startMs: number, audio = `AUDIO-${speaker}-${startMs}`) =>
    ({ type: "piece", speaker, startMs, endMs: startMs + 5_000, mime: "audio/ogg", audio, startedAt: T0 }) as const;
  /** Time moves on (Cloud AI is read at most every few seconds unless forced). */
  const later = (ms = 5_000) => vi.setSystemTime(Date.now() + ms);
  const tick = () => event({ type: "tick" });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, engine: "cloud" });
  });

  it("records with no speech model at all: nothing is checked, loaded or downloaded", async () => {
    // Nothing on the laptop: with Cloud AI that doesn't matter.
    h.offscreen = async (c) => (c.type === "caps" ? { webgpu: false, deviceMemoryGb: 8, cores: 8, cached: [] } : true);
    const r = await request({ type: "start", tabId: 7 });
    expect(r).toEqual({ ok: true, value: undefined });
    expect(status()).toMatchObject({ phase: "recording", engine: "cloud", tier: null, model: null });
    expect(h.toOffscreen.map((c) => c.type)).toEqual(["caps", "capture"]);
    expect(h.toOffscreen[1]).toMatchObject({ type: "capture", engine: "cloud", tier: null, language: "en" });
    expect(node.meetings.get("m1")!.model).toBe("Cloud AI");
  });

  it("follows Cloud AI notes when transcription was never chosen", async () => {
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, notesEngine: "cloud" });
    await request({ type: "start", tabId: 7 });
    expect(status().engine).toBe("cloud");
    expect(h.toOffscreen[1]).toMatchObject({ engine: "cloud" });
  });

  it("sends each stretch in order with its index, start, language and speaker, then names the lines from the call page", async () => {
    await request({ type: "start", tabId: 7 });
    await speakers(T0, ["Eve"], { participants: ["Eve", "John", "Alex"], self: "Alex" });
    await speakers(T0 + 4_000, []);
    await event(piece("others", 0));
    await event(piece("you", 6_000));
    expect(node.pieceSends.map((p) => [p.index, p.startMs, p.speaker, p.language, p.mime, p.audio])).toEqual([
      [0, 0, "others", "en", "audio/ogg", "AUDIO-others-0"],
      [1, 6_000, "you", "en", "audio/ogg", "AUDIO-you-6000"],
    ]);
    node.landPiece("m1", 0, ["Hi, Eve here", "Shall we start?"]);
    node.landPiece("m1", 1, ["Yes, let's"]);
    later();
    await tick();
    const lines = [...node.meetings.get("m1")!.segments.values()].sort((a, b) => a.seq - b.seq);
    expect(lines.map((l) => [l.seq, l.speaker, l.name, l.text])).toEqual([
      [0, "others", "Eve", "Hi, Eve here"],
      [1, "others", "Eve", "Shall we start?"],
      [100, "you", "Alex", "Yes, let's"],
    ]);
    expect(status().lines.map((l) => [l.speaker, l.name, l.text])).toEqual([
      ["others", "Eve", "Hi, Eve here"],
      ["others", "Eve", "Shall we start?"],
      ["you", "Alex", "Yes, let's"],
    ]);
    expect(h.session.get("sylence:transcript")).toHaveLength(3);
    // The pieces are done: their audio is gone from storage.
    expect([...h.local.keys()].filter((k) => k.startsWith("sylence:cloud-piece:"))).toEqual([]);
  });

  it("lines with no name on the call page keep You / Others", async () => {
    h.tab = { url: "https://example.com/call", title: "A call" };
    await request({ type: "start", tabId: 7 });
    await event(piece("others", 0));
    node.landPiece("m1", 0, ["Hello"]);
    later();
    await tick();
    expect(node.named).toEqual([]);
    expect(node.meetings.get("m1")!.segments.get(0)).toMatchObject({ speaker: "others", name: "" });
  });

  it("keeps at most three pieces out, and sends the next as one lands", async () => {
    await request({ type: "start", tabId: 7 });
    for (let i = 0; i < 5; i++) await event(piece("others", i * 6_000));
    expect(node.pieceSends.map((p) => p.index)).toEqual([0, 1, 2]);
    node.landPiece("m1", 1, ["two"]);
    later();
    await tick();
    expect(node.pieceSends.map((p) => p.index)).toEqual([0, 1, 2, 3]);
    expect(node.inFlight("m1")).toEqual([0, 2, 3]);
  });

  it("sends a piece again only after it failed", async () => {
    await request({ type: "start", tabId: 7 });
    await event(piece("others", 0));
    later();
    await tick();
    expect(node.pieceSends).toHaveLength(1);
    node.failPiece("m1", 0, "timed_out");
    later();
    await tick();
    expect(node.pieceSends.map((p) => p.index)).toEqual([0, 0]);
    expect(status().cloudStopped ?? null).toBeNull();
  });

  it("a refusal no retry fixes stops Cloud AI for the call and offers this laptop, which takes over on yes", async () => {
    await request({ type: "start", tabId: 7 });
    await event(piece("others", 0));
    await event(piece("others", 6_000));
    node.failPiece("m1", 1, "not_approved", true);
    later();
    await tick();
    const st = status();
    expect(st.cloudStopped).toBe(explainCode("not_approved"));
    expect(st.engine).toBe("cloud");
    expect(h.toOffscreen.at(-1)).toEqual({ target: "offscreen", type: "cloudStopped" });
    const note = h.notifications.find((n) => n.id === "sylence-cloud-stopped")!;
    expect(note.options.message).toMatch(/Transcribe the rest of the call on this laptop\?/);
    expect(note.options.buttons).toEqual([{ title: "Use this laptop" }]);
    // Nothing downloads until the person says yes.
    expect(h.toOffscreen.map((c) => c.type)).not.toContain("localSpeech");
    expect(h.toOffscreen.map((c) => c.type)).not.toContain("preload");
    // No more pieces for this call.
    await event(piece("others", 12_000));
    expect(node.pieceSends.map((p) => p.index)).toEqual([0, 1]);

    await request({ type: "useLaptopSpeech" });
    expect(h.toOffscreen.at(-1)).toEqual({ target: "offscreen", type: "localSpeech", tier: "ultralight" });
    expect(status()).toMatchObject({ engine: "local", tier: "ultralight", cloudStopped: null });
    expect(h.cleared).toContain("sylence-cloud-stopped");
    // The laptop's lines are numbered after every piece Cloud AI may still store.
    await event({ type: "model", tier: "ultralight", state: "ready" });
    await event(segment("others", 13_000, "From the laptop now"));
    const seqs = [...node.meetings.get("m1")!.segments.keys()];
    expect(Math.min(...seqs)).toBeGreaterThanOrEqual(200);
  });

  it("the notification's button takes this laptop too", async () => {
    node.pieceRefusal = { code: "out_of_requests", fatal: true };
    await request({ type: "start", tabId: 7 });
    await event(piece("you", 0));
    expect(status().cloudStopped).toBe(explainCode("out_of_requests"));
    for (const l of h.buttonListeners) l("sylence-cloud-stopped", 0);
    await settle();
    expect(h.toOffscreen.at(-1)).toMatchObject({ type: "localSpeech" });
  });

  it("keeps waiting pieces across a service worker restart", async () => {
    await request({ type: "start", tabId: 7 });
    for (let i = 0; i < 4; i++) await event(piece("others", i * 6_000));
    expect(node.pieceSends).toHaveLength(3);
    // Chrome stops the worker; a new one starts with what storage kept.
    const kept = { local: new Map(h.local), session: new Map(h.session), node };
    vi.resetModules();
    h = installChrome();
    for (const [k, v] of kept.local) h.local.set(k, v);
    for (const [k, v] of kept.session) h.session.set(k, v);
    h.offscreenOpen = true;
    node = kept.node;
    await import("./index");
    node.landPiece("m1", 0, ["first"]);
    later();
    await tick();
    expect(node.pieceSends.map((p) => [p.index, p.audio])).toEqual([
      [0, "AUDIO-others-0"],
      [1, "AUDIO-others-6000"],
      [2, "AUDIO-others-12000"],
      [3, "AUDIO-others-18000"],
    ]);
    expect(node.texts("m1")).toEqual(["first"]);
  });

  it("at the end waits for the pieces out, and runs no second pass", async () => {
    h.offscreen = async (c) => (c.type === "caps" ? { webgpu: true, deviceMemoryGb: 8, cores: 8, cached: ["best"] } : true);
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, engine: "cloud", improveAfterCall: true });
    await request({ type: "start", tabId: 7 });
    await event(piece("others", 0));
    await request({ type: "stop" });
    node.landPiece("m1", 0, ["Last words"]);
    await event({ type: "drained", durationMs: 9_000 });
    await settle(40);
    const done = status();
    expect(done.phase).toBe("saved");
    expect(done.improved ?? null).toBeNull();
    expect(h.toOffscreen.map((c) => c.type)).not.toContain("improve");
    expect(node.meetings.get("m1")!.ended).toBe(true);
    expect(node.texts("m1")).toEqual(["Last words"]);
    expect(h.local.get("sylence:cloud")).toBeUndefined();
  });
});

describe("service worker: one engine for the whole call", () => {
  /** A laptop with every model downloaded: whatever runs here could run. */
  const laptop = () => {
    h.offscreen = async (c) => {
      if (c.type === "caps") return { webgpu: true, deviceMemoryGb: 8, cores: 8, cached: ["best", "light"], cachedNotes: ["small", "better"] };
      if (c.type === "improve") {
        setTimeout(() => void event({ type: "improved", startedAt: 0, lines: [{ speaker: "others", startMs: 0, endMs: 2_000, text: "Eve, can you send the deck by Friday?" }] }), 0);
      }
      if (c.type === "notes") {
        setTimeout(() => void event({ type: "notes", notes: { summary: "Eve sends the deck to the design team by Friday after the review.", actions: [] } }), 0);
      }
      return true;
    };
  };
  const recordAndStop = async (midCall?: () => void) => {
    await request({ type: "start", tabId: 7 });
    await event({ type: "model", tier: "best", state: "ready" });
    await event(segment("others", 0, "Eve, can you send the deck by Friday?"));
    midCall?.();
    await request({ type: "stop" });
    await event({ type: "drained", durationMs: 9_000 });
    await settle(80);
  };
  const sent = () => h.toOffscreen.map((c) => c.type);

  it("this laptop: the cleanup pass and the notes run here, and Cloud AI is never asked, even where notes were kept on Cloud AI", async () => {
    laptop();
    // What an earlier version kept: transcription here, Smart notes by Cloud AI (a mixed setup).
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, transcription: "local", notesEngine: "cloud", smartNotes: true, improveAfterCall: true });
    await recordAndStop();
    expect(status().engine).toBe("local");
    expect(sent()).toContain("improve");
    expect(h.toOffscreen.find((c) => c.type === "notes")).toMatchObject({ model: "small" });
    expect(node.keys.get("analyzeWithAi")).toBeUndefined();
    expect(node.aiAsked).toEqual([]);
    expect(status()).toMatchObject({ phase: "saved", improved: { done: true }, notesBy: { kind: "model", model: "small" } });
  });

  it.skipIf(!CLOUD_AI_READY)("Cloud AI: the notes are asked of Cloud AI; no notes model or second pass runs here, though both are downloaded", async () => {
    laptop();
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, engine: "cloud", smartNotes: true, improveAfterCall: true });
    await recordAndStop();
    expect(h.toOffscreen.find((c) => c.type === "capture")).toMatchObject({ engine: "cloud", tier: null });
    expect(sent()).not.toContain("improve");
    expect(sent()).not.toContain("notes");
    expect(sent()).not.toContain("preloadNotes");
    expect(sent()).not.toContain("preload");
    expect(node.aiAsked).toEqual([{ meetingId: "m1", model: "z-ai/glm-5.3-flash" }]);
    expect(status()).toMatchObject({ phase: "saved", notesBy: { kind: "cloud", queued: 3 } });
    expect(status().improved ?? null).toBeNull();
  });

  it.skipIf(!CLOUD_AI_READY)("the engine the call started with decides: choosing this laptop mid-call leaves that call's notes with Cloud AI", async () => {
    laptop();
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, engine: "cloud", smartNotes: true, improveAfterCall: true });
    await recordAndStop(() => h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, engine: "local", smartNotes: true, improveAfterCall: true }));
    expect(node.aiAsked).toHaveLength(1);
    expect(sent()).not.toContain("notes");
    expect(sent()).not.toContain("improve");
  });

  it.skipIf(!CLOUD_AI_READY)("…and choosing Cloud AI mid-call leaves a laptop call's notes and cleanup pass on the laptop", async () => {
    laptop();
    h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, engine: "local", smartNotes: true, improveAfterCall: true });
    await recordAndStop(() => h.local.set("sylence:settings", { ...DEFAULT_SETTINGS, engine: "cloud", smartNotes: true, improveAfterCall: true }));
    expect(node.aiAsked).toEqual([]);
    expect(sent()).toContain("notes");
    expect(sent()).toContain("improve");
  });

  describe("settings migration", () => {
    async function workerOver(local: Map<string, unknown>): Promise<void> {
      vi.resetModules();
      h = installChrome();
      for (const [k, v] of local) h.local.set(k, v);
      await import("./index");
      await settle();
    }
    const kept = (settings: object, version = 1) =>
      workerOver(new Map<string, unknown>([["sylence:auth", AUTH], ["sylence:settings-version", version], ["sylence:settings", { ...DEFAULT_SETTINGS, ...settings }]]));

    it.each([
      ["Cloud AI transcribed", { transcription: "cloud", notesEngine: "local" }, "cloud"],
      ["Cloud AI wrote the notes and transcription followed it", { notesEngine: "cloud" }, "cloud"],
      ["an older version's Cloud AI notes", { notesEngine: "nearai" }, "cloud"],
      ["transcribed here, notes by Cloud AI", { transcription: "local", notesEngine: "cloud" }, "local"],
      ["everything here", { notesEngine: "local" }, "local"],
      ["nothing chosen", {}, "local"],
    ])("%s → %s, keeping the local model sizes", async (_what, before, engine) => {
      await kept({ ...before, tier: "light", notesModel: "small" });
      const after = h.local.get("sylence:settings") as Record<string, unknown>;
      expect(after).toMatchObject({ engine, tier: "light", notesModel: "small" });
      expect(after).not.toHaveProperty("transcription");
      expect(after).not.toHaveProperty("notesEngine");
      expect(h.local.get("sylence:settings-version")).toBe(SETTINGS_VERSION);
    });

    it("runs every step an install hasn't had: the recording notice off, and one engine", async () => {
      await kept({ announceRecording: true, transcription: "cloud" }, 0);
      expect(h.local.get("sylence:settings")).toMatchObject({ announceRecording: false, engine: "cloud" });
    });

    it("leaves a migrated install's choices alone", async () => {
      await kept({ engine: "local", announceRecording: true }, SETTINGS_VERSION);
      expect(h.local.get("sylence:settings")).toMatchObject({ engine: "local", announceRecording: true });
    });
  });
});
