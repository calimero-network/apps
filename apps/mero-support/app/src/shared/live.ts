// What a public link's visitor (the widget's customer) can do beyond calling the desk's public
// methods, and what it does instead where the cluster cannot. Core 1.0.3 lets a visitor hear the
// events the desk addresses to its key, take part in presence and send a call's byte body, each
// gated by the release (`[package.metadata.calimero.visitors]`), the link (`maxBodyBytes`) and
// the cluster version 1.0.3:
// https://calimero-network.github.io/core/protocol/organizations/#public-links
//
// Below that version, on every cluster still on 1.0.0-rc.47, the node answers `409
// FEATURE_NOT_ACTIVE`, or `403 VISITOR_ONLY` as on any route but a public method, and the widget
// keeps what it did before: it polls, says "typing" through the desk's `typing` call, and sends
// a large file in pieces. Pure logic, unit-tested in live.test.ts.

/** A refusal as mero-js, the devserver and backend.js's `wrap` raise them. */
export interface Refusal {
  status?: number;
  code?: string;
}

/**
 * Whether a refusal means this cluster, release or link does not offer the feature to a visitor
 * (so the widget falls back for good), not that this one request failed.
 */
export function unsupported(e: unknown): boolean {
  const { status, code } = (e ?? {}) as Refusal;
  if (code === "FEATURE_NOT_ACTIVE" || code === "VISITOR_ONLY") return true;
  // An earlier release of the desk: no such method, or one that takes no body.
  if (code === "UnknownMethod" || code === "NO_BODY_EXPECTED") return true;
  // A route the node does not have, or a link that takes no bodies (`maxBodyBytes` 0).
  return status === 404 || status === 405 || status === 501 || (status === 403 && code === "FORBIDDEN");
}

/** The largest byte body a visitor sends through the widget's link (`maxBodyBytes`): `uploadBody` takes 10 MiB. */
export const VISITOR_BODY_BYTES = 10 * 1024 * 1024;

/**
 * Whether making a public link was refused for its `maxBodyBytes` alone, so the console makes
 * it again without: `409 FEATURE_NOT_ACTIVE` below cluster version 1.0.3, or rc.47's `400`/`422`
 * for a field it does not know. Both come before the passkey prompt.
 */
export function linkBodiesRefused(e: unknown): boolean {
  const { status, code } = (e ?? {}) as Refusal;
  return code === "FEATURE_NOT_ACTIVE" || status === 400 || status === 422;
}

/** A public link as the console lists it (`GET /apps/{app}/public-links`'s `items`): never its token. */
export interface PublicLink {
  link: string;
  label?: string | null;
  /** The largest byte body one visitor's call may send through it (0: none); absent before cluster version 1.0.3. */
  maxBodyBytes?: number;
  expired?: boolean;
  createdBy?: string;
  /** Unix seconds. */
  createdAt?: number;
}

/**
 * Whether a link takes the widget's files as one byte body: `true` when its `maxBodyBytes` admits
 * what `uploadBody` takes, `false` when it admits less (0 for a link made before), `undefined`
 * where the node's list does not say (a cluster before cluster version 1.0.3).
 */
export function linkTakesUploads(l: PublicLink): boolean | undefined {
  if (typeof l.maxBodyBytes !== "number") return undefined;
  return l.maxBodyBytes >= VISITOR_BODY_BYTES;
}

/**
 * Whether the console offers to give an existing link uploads (`POST /apps/{app}/public-links/{link}
 * { maxBodyBytes }`): a live link the list shows taking less than the widget sends.
 * https://calimero-network.github.io/core/protocol/blobs/#bodies-from-visitors
 */
export function canAllowUploads(l: PublicLink): boolean {
  return linkTakesUploads(l) === false && !l.expired;
}

/** What the console says when the cluster cannot change a link's allowance yet. */
export const LINK_UPLOADS_UNSUPPORTED =
  "This cluster doesn't support uploads on an existing link yet (it comes with core 1.0.0-rc.48): the widget keeps sending files through this link in pieces.";

/**
 * Whether giving a link uploads was refused because the cluster does not have it, not this
 * request: `409 FEATURE_NOT_ACTIVE` below cluster version 1.0.3, or a node with no such route
 * (`405`, `501`). A `404` (the link is gone) or `403` (not a manager) is a plain error.
 */
export function linkUploadsUnsupported(e: unknown): boolean {
  const { status, code } = (e ?? {}) as Refusal;
  return code === "FEATURE_NOT_ACTIVE" || status === 405 || status === 501;
}

/** A byte count as people read it: `10 MiB`, `512 KiB`, `300 B`. */
export function sizeLabel(n: number): string {
  if (n >= 1024 * 1024) return `${+(n / (1024 * 1024)).toFixed(1)} MiB`;
  if (n >= 1024) return `${+(n / 1024).toFixed(1)} KiB`;
  return `${n} B`;
}

/** Whether a file the node refused as a body may still go in pieces: unsupported, or past the link's own limit. */
export function sendInPiecesInstead(e: unknown): boolean {
  return unsupported(e) || (e as Refusal | null)?.status === 413;
}

/** What a stream does now: opening, open, waiting to open again, or refused for good. */
export type StreamMode = "connecting" | "live" | "retrying" | "unsupported";

export interface FollowOptions<T> {
  /** Opens the stream: resolves once the node accepted it (its frames), rejects with its refusal. */
  open: (signal: AbortSignal) => Promise<AsyncIterable<T>>;
  onFrame: (frame: T) => void;
  onMode?: (mode: StreamMode) => void;
  /** First wait before opening again, doubled up to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface Follower {
  readonly mode: StreamMode;
  /** The stream is open: whoever polls in its place may stop. */
  readonly live: boolean;
  stop(): void;
}

const sleeping = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

/**
 * Follows a server-sent stream: opens it, hands each frame on, and opens it again after a drop
 * with a growing wait. A refusal that says the feature is not there (`unsupported`) ends it for
 * good, in mode `unsupported`; until then the caller polls whenever `live` is false.
 */
export function follow<T>({ open, onFrame, onMode = () => {}, retryMs = 3000, maxRetryMs = 60000, sleep = sleeping }: FollowOptions<T>): Follower {
  const ctl = new AbortController();
  let mode: StreamMode = "connecting";
  const set = (m: StreamMode) => { if (m !== mode) { mode = m; onMode(m); } };
  void (async () => {
    let wait = retryMs;
    while (!ctl.signal.aborted) {
      try {
        const frames = await open(ctl.signal);
        if (ctl.signal.aborted) return;
        set("live");
        wait = retryMs;
        for await (const frame of frames) {
          if (ctl.signal.aborted) return;
          onFrame(frame);
        }
      } catch (e) {
        if (ctl.signal.aborted) return;
        if (unsupported(e)) { set("unsupported"); return; }
      }
      if (ctl.signal.aborted) return;
      set("retrying");
      await sleep(wait, ctl.signal);
      wait = Math.min(wait * 2, maxRetryMs);
    }
  })();
  return {
    get mode() { return mode; },
    get live() { return mode === "live"; },
    stop: () => ctl.abort(),
  };
}

/** What the visitor publishes on the desk's presence: the conversation it has open, and whether it types. */
export interface VisitorHere {
  conv: string;
  typing: boolean;
}

export interface VisitorPresenceOptions {
  /** Publishes the visitor's presence (null leaves); rejects with the node's refusal. */
  publish: (state: VisitorHere | null) => Promise<unknown>;
  /** The desk's `typing` call, a log entry: the fallback. */
  call: (conv: string) => Promise<unknown>;
  now?: () => number;
  /** Heartbeat: the node drops an entry not refreshed for 7 s. */
  everyMs?: number;
}

/** How long one keystroke keeps "typing" on. */
const TYPING_LASTS_MS = 5000;

/**
 * The visitor on the desk's presence, where the cluster lets a visitor publish (in memory, never
 * in the desk's log): while a conversation is open, `{ conv, typing }` with a heartbeat, so its
 * agents see the customer there and typing, and know the widget follows presence. Where the node
 * refuses (`unsupported`), "typing" goes through the desk's `typing` call instead, at most every
 * 4 s, each call being a log entry.
 */
export function visitorPresence({ publish, call, now = Date.now, everyMs = 5000 }: VisitorPresenceOptions) {
  let presence: boolean | undefined; // unknown until the first answer
  let conv: string | null = null;
  let typingUntil = 0;
  let lastCall = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let lapse: ReturnType<typeof setTimeout> | undefined;
  const stopTimer = () => { clearInterval(timer); clearTimeout(lapse); timer = undefined; };
  const viaCall = (c: string) => {
    if (now() - lastCall < 4000) return;
    lastCall = now();
    call(c).catch(() => {});
  };
  const send = () => {
    const c = conv;
    if (c === null) return;
    publish({ conv: c, typing: now() < typingUntil }).then(
      () => { presence = true; },
      (e) => {
        if (!unsupported(e)) return;
        presence = false;
        stopTimer();
        if (now() < typingUntil) viaCall(c);
      },
    );
  };
  return {
    /** Whether presence works for this visitor, once known. */
    get presence() { return presence; },
    /** A conversation is on screen. */
    open(c: string) {
      conv = c;
      typingUntil = 0;
      if (presence === false) return;
      send();
      stopTimer();
      timer = setInterval(send, everyMs);
    },
    /** No conversation on screen (or the messenger closed): leave. */
    close() {
      stopTimer();
      if (conv !== null && presence) publish(null).catch(() => {});
      conv = null;
      typingUntil = 0;
    },
    /** A keystroke in the open conversation. */
    typed() {
      if (conv === null) return;
      if (presence === false) return viaCall(conv);
      const was = now() < typingUntil;
      typingUntil = now() + TYPING_LASTS_MS;
      // Say when it lapses, not only at the next heartbeat.
      clearTimeout(lapse);
      lapse = setTimeout(() => { if (now() >= typingUntil) send(); }, TYPING_LASTS_MS + 50);
      if (!was) send();
    },
    /** Sent: no longer typing (a call's "typing" ends with the message by itself). */
    stopped() {
      if (now() >= typingUntil) return;
      typingUntil = 0;
      if (presence !== false) send();
    },
  };
}

/** One presence entry as a visitor's stream shows it: a member's entry addressed to it. */
export interface PresenceFrame {
  account: string;
  state: string | null;
}

/** What an agent's console publishes, as the customer it addresses sees it. */
export interface AgentHere {
  conv?: string | null;
  writing?: string | null;
  name?: string;
}

/**
 * Who is writing a reply in conversation `conv`, from the entries addressed to this visitor
 * (account -> state): the agents' names, never their accounts.
 */
export function agentsTyping(entries: Map<string, AgentHere>, conv: string): string[] {
  const out: string[] = [];
  for (const v of entries.values()) {
    if (v && String(v.conv) === String(conv) && v.writing === "reply") out.push(v.name || "Support");
  }
  return out;
}

export interface UploadOptions {
  /** Sends the file as one byte body (`uploadBody`), answering the upload's id. */
  body?: (file: File) => Promise<string>;
  /** Sends it in pieces (`beginUpload`, `uploadPart`), answering the upload's id. */
  pieces: (file: File) => Promise<string>;
  /** Remembers, across messages, that this cluster or link takes no body. */
  caps: { bodies?: boolean };
}

/**
 * A message's large files as uploads `send` names: each as one byte body where the node takes a
 * visitor's (cluster version 1.0.3 and a link with `maxBodyBytes`), else in pieces, as before.
 */
export async function uploadAll(files: File[], { body, pieces, caps }: UploadOptions): Promise<string[]> {
  const ids: string[] = [];
  for (const f of files) {
    if (body && caps.bodies !== false) {
      try {
        ids.push(await body(f));
        caps.bodies = true;
        continue;
      } catch (e) {
        if (!sendInPiecesInstead(e)) throw e;
        if (unsupported(e)) caps.bodies = false;
      }
    }
    ids.push(await pieces(f));
  }
  return ids;
}
