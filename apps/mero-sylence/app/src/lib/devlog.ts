/**
 * Developer logs: what this page asked the network and what came back, kept in this
 * browser so a person can hand them to a developer ("Get developer logs" on a call).
 *
 * Only the shape of what happened is kept: which method or route, for which call (its
 * random id), how long it took, whether it worked, the error's status and code, and
 * counts and byte sizes. Never arguments, results, titles, names, transcripts, notes,
 * share tokens or keys. Error text is scrubbed of quoted text, addresses, emails, long
 * ids and numbers before it is kept, and cut short.
 */

export type DevKind = "call" | "view" | "upload" | "stream" | "check" | "error" | "event";

export interface DevEntry {
  /** ISO time. */
  at: string;
  kind: DevKind;
  /** The contract method, route or event name. */
  name: string;
  /** The call (meeting) it was about: its random id. */
  meeting?: string;
  ok: boolean;
  /** How long it took, in ms. */
  ms?: number;
  /** HTTP status, when the node answered one. */
  status?: number;
  /** The node's or app's error code (`NotFound`, `RATE_LIMITED`, …). */
  code?: string;
  /** The error, scrubbed ({@link scrub}). */
  error?: string;
  /** Counts and sizes only. */
  detail?: Record<string, number | boolean>;
}

const KEY = "sylence:devlog";
/** How many entries are kept; the oldest go first. */
export const DEVLOG_MAX = 1500;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function store(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

let memory: DevEntry[] | null = null;
let flushing: ReturnType<typeof setTimeout> | null = null;

function load(s: Store | null = store()): DevEntry[] {
  if (memory) return memory;
  try {
    const raw = s?.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    memory = Array.isArray(v) ? (v as DevEntry[]).slice(-DEVLOG_MAX) : [];
  } catch {
    memory = [];
  }
  return memory;
}

function flush(s: Store | null = store()) {
  flushing = null;
  try {
    s?.setItem(KEY, JSON.stringify(load(s)));
  } catch {
    /* full or unavailable: kept for this page only */
  }
}

/**
 * Error text without anything private: quoted text, URLs, emails, long ids and tokens,
 * long numbers, then cut to 160 characters. What's left is the shape of the error
 * ("the model answered …", "no such stream").
 */
export function scrub(text: string): string {
  return text
    .replace(/"[^"]*"|'[^']*'|“[^”]*”|`[^`]*`/g, "…")
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/\b[A-Za-z0-9_-]{20,}\b/g, "<id>")
    .replace(/\b\d{6,}\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/** The status, code and scrubbed message of `e`. */
export function describeError(e: unknown): Pick<DevEntry, "status" | "code" | "error"> {
  const o = (e ?? {}) as { status?: unknown; code?: unknown; appCode?: unknown; name?: unknown; message?: unknown };
  const status = typeof o.status === "number" ? o.status : undefined;
  const code = typeof o.appCode === "string" ? o.appCode : typeof o.code === "string" ? o.code : typeof o.name === "string" && o.name !== "Error" ? o.name : undefined;
  const message = e instanceof Error ? e.message : typeof o.message === "string" ? o.message : String(e);
  return {
    ...(status === undefined ? {} : { status }),
    ...(code ? { code: code.slice(0, 40) } : {}),
    error: scrub(message),
  };
}

/** Keeps `entry` (time stamped now unless it has one). */
export function record(entry: Omit<DevEntry, "at"> & { at?: string }): void {
  const list = load();
  list.push({ at: new Date().toISOString(), ...entry });
  if (list.length > DEVLOG_MAX) list.splice(0, list.length - DEVLOG_MAX);
  flushing ??= setTimeout(() => flush(), 500);
}

/** Runs `work`, keeping how it went: kind, name, call, time, and on failure the error's shape. */
export async function track<T>(
  kind: DevKind,
  name: string,
  meeting: string | undefined,
  work: () => Promise<T>,
  detail?: Record<string, number | boolean>,
): Promise<T> {
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  const took = () => Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - start);
  try {
    const out = await work();
    record({ kind, name, ...(meeting ? { meeting } : {}), ok: true, ms: took(), ...(detail ? { detail } : {}) });
    return out;
  } catch (e) {
    record({ kind, name, ...(meeting ? { meeting } : {}), ok: false, ms: took(), ...describeError(e), ...(detail ? { detail } : {}) });
    throw e;
  }
}

/** Every kept entry, oldest first. */
export function entries(): DevEntry[] {
  return [...load()];
}

/** Tests: forget everything. */
export function clearDevlog(): void {
  memory = [];
  if (flushing) clearTimeout(flushing);
  flushing = null;
  try {
    store()?.removeItem(KEY);
  } catch {
    /* nothing kept */
  }
}

/** The meeting id an app call's arguments name, if any (its random id, nothing else). */
export function meetingOf(args: unknown): string | undefined {
  const id = (args as { meetingId?: unknown } | null)?.meetingId;
  return typeof id === "string" && /^[0-9a-f]{1,64}$/.test(id) ? id : undefined;
}

let watching = false;

/** Keeps the page's uncaught errors and rejected promises too (scrubbed, no stack). */
export function watchPageErrors(target: Pick<Window, "addEventListener"> | undefined = typeof window === "undefined" ? undefined : window): void {
  if (watching || !target) return;
  watching = true;
  target.addEventListener("error", (e: Event) => {
    const err = (e as ErrorEvent).error ?? (e as ErrorEvent).message;
    record({ kind: "error", name: "page error", ok: false, ...describeError(err) });
  });
  target.addEventListener("unhandledrejection", (e: Event) => {
    record({ kind: "error", name: "unhandled rejection", ok: false, ...describeError((e as PromiseRejectionEvent).reason) });
  });
}
